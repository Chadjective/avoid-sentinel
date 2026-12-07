/**
 * AVOID Sentinel server: the website, a small JSON API, and the scheduled
 * watchlist check that records new warnings on Solana. One process, so the
 * whole product runs as a single Railway service.
 *
 *   npm start
 *
 * Settings: PORT, COINGECKO_PRO_API_KEY, SENTINEL_DATA_DIR (a persistent
 * volume in production), SENTINEL_WATCHLIST (comma-separated token addresses
 * to watch), SENTINEL_CHECK_HOURS (default 6), SOLANA_CLUSTER, SOLANA_RPC_URL,
 * SENTINEL_WALLET_SECRET. With no wallet secret, warnings are kept but not recorded.
 * Optional: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID post each new warning to a chat.
 * REPEAT_WINNERS_URL changes where briefs read the Repeat Winners feed from.
 * TELEGRAM_BOT_TOKEN alone also starts the bot's /brief replies (long polling);
 * SENTINEL_DISABLE_TELEGRAM_BOT=1 turns that off. The daily scorecard is built
 * and recorded once per UTC day; SENTINEL_DISABLE_SCORECARD=1 turns that off.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBrief } from "./brief.js";
import { Watchlist, runCheck } from "./watchlist.js";
import { fingerprint, keypairFromSecret } from "./record.js";
import { clients, settings } from "./settings.js";
import { attachChanges, SnapshotStore } from "./compare.js";
import { Outcomes } from "./outcomes.js";
import { postToTelegram, telegramConfig } from "./telegram.js";
import { HttpError } from "../../engine/src/http.js";
import { buildScorecard, canonicalJson, dailyScorecard, DATE, loadSeries, ScorecardArchive, sha256Hex } from "./scorecard.js";
import { ModelRegistry } from "./models.js";
import { solanaChain } from "./memoOnce.js";
import { TelegramBot } from "./telegramBot.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { fetchHistory, type WarningModelSource } from "./brief.js";
import { loadWarningModel } from "./warningModel.js";
import { registerModel } from "./models.js";
import { loadStudyTokens, replay, REPLAY_RULES, SKIPPED_RULES, RUN_UP_DAYS, FOLLOW_DAYS } from "./replay.js";
import { registerTools } from "./mcpTools.js";
import { describeAdd, PublicWatch, type Validate } from "./publicWatch.js";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// Wrapped SOL and the main stablecoins: not meme tokens, so not suggested for a watchlist.
const SKIP_HOLDINGS = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYLCU6eVYH6Gy2T",
]);
const PUBLIC_DIR = fileURLToPath(new URL("../web/", import.meta.url));
const s = settings();
const { cg, avoid, thresholds, repeatWinners } = clients();
const wl = new Watchlist(s.dataDir);
const snapshots = new SnapshotStore(s.dataDir);
const outcomes = new Outcomes(cg);
const telegram = telegramConfig(process.env);
const port = Number(process.env.PORT ?? 3000);
// Daniel's warning model: registered on Solana at start-up, shown only once registered.
let warningModel: WarningModelSource | undefined;
try {
  const loaded = loadWarningModel(join(process.cwd(), "data/sentinel-warning-model.json"));
  warningModel = { loaded, registration: () => { const m = models.list().find((x) => x.sha256 === loaded.sha256); return m ? { registeredAt: m.registeredAt, explorerUrl: m.explorerUrl } : null; } };
} catch (e) {
  console.error("warning model not loaded:", e instanceof Error ? e.message : e);
}
const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
const bot = botToken && process.env.SENTINEL_DISABLE_TELEGRAM_BOT !== "1"
  ? new TelegramBot({ token: botToken, siteUrl: (process.env.SENTINEL_SITE_URL || "https://avoid-sentinel-production.up.railway.app").replace(/\/$/, ""), brief: async (mint) => attachChanges(snapshots, await buildBrief(cg, avoid, mint, { thresholds, avoidSiteUrl: s.avoidSiteUrl, repeatWinners, warningModel })) })
  : null;
if (bot) void bot.run();
const checkHours = Number(process.env.SENTINEL_CHECK_HOURS ?? 6);
const walletAddress = s.walletSecret ? keypairFromSecret(s.walletSecret).publicKey.toBase58() : null;
const archive = new ScorecardArchive(s.dataDir);
const models = new ModelRegistry(s.dataDir);
const memoChain = s.walletSecret ? solanaChain({ rpcUrl: s.rpcUrl, cluster: s.cluster, payer: keypairFromSecret(s.walletSecret) }) : null;
/** Public read-only records that the Verify page on another site reads from the browser. */
const OPEN = { "access-control-allow-origin": "*" };
const publicWatch = new PublicWatch(wl, s.dataDir);
if (warningModel && memoChain && process.env.SENTINEL_DISABLE_MODEL_REGISTRATION !== "1") {
  void registerModel({ raw: warningModel.loaded.raw, dataDir: s.dataDir, chain: memoChain })
    .then((r) => console.log(`warning model ${r.name} ${r.sha256.slice(0, 16)}…: ${r.result.action}${r.result.record.explorerUrl ? ` ${r.result.record.explorerUrl}` : ""}`))
    .catch((e) => console.error("warning model registration failed (retried at next start):", e instanceof Error ? e.message.slice(0, 200) : e));
}
const study = loadStudyTokens(join(process.cwd(), "data/study-tokens.json"));
const replayCache = new Map<string, { at: number; body: unknown }>();
/** A visitor's token is accepted only if CoinGecko has on-chain data for it on Solana. */
const validateToken: Validate = async (mint) => {
  try {
    const a = (await cg.tokenInfo(mint)).data?.data?.attributes;
    return a?.name || a?.symbol ? { ok: true, symbol: a.symbol ?? null } : { ok: false, reason: "CoinGecko has no on-chain data for that address" };
  } catch (err) {
    return { ok: false, reason: err instanceof HttpError && err.status === 404 ? "CoinGecko has no on-chain data for that address" : "could not check it with CoinGecko just now; try again later" };
  }
};

// Seed the operator's watchlist from settings (adding is idempotent).
const seed = (process.env.SENTINEL_WATCHLIST ?? "").split(",").map((x) => x.trim()).filter((x) => MINT.test(x));
if (seed.length) wl.add(seed);

// ---- Rate limit: each brief costs about eight CoinGecko calls, so cap per visitor. ----
const hits = new Map<string, number[]>();
function allowed(ip: string, perHour: number): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= perHour) { hits.set(ip, recent); return false; }
  recent.push(now); hits.set(ip, recent); return true;
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon" };

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", "x-content-type-options": "nosniff", ...headers });
  res.end(text);
}

function serveStatic(path: string, res: ServerResponse) {
  const clean = normalize(path).replace(/^(\.\.[/\\])+/, "");
  let file = join(PUBLIC_DIR, clean === "/" ? "index.html" : clean);
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file) || statSync(file).isDirectory()) file = join(PUBLIC_DIR, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": extname(file) === ".html" ? "no-cache" : "public, max-age=3600" });
  res.end(readFileSync(file));
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { size += c.length; if (size > max) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** The visitor's address as Railway's proxy saw it: the LAST x-forwarded-for entry (earlier ones are whatever the client sent). */
const clientIp = (req: IncomingMessage) => String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "?").split(",").at(-1)!.trim();

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://local");
  const p = url.pathname;

  // Hosted MCP server (Streamable HTTP, stateless): the same tools as `npm run mcp`, public mode.
  if (p === "/mcp") {
    if (req.method !== "POST") return send(res, 405, { error: "This MCP server takes POST requests (Streamable HTTP, stateless)." }, { allow: "POST" });
    const ip = clientIp(req);
    if (!allowed(`mcp:${ip}`, 240)) return send(res, 429, { error: "Too many requests this hour." });
    const server = new McpServer({ name: "avoid-sentinel", version: "0.2.0" });
    registerTools(server, { cg, avoid, thresholds, repeatWinners, wl, snapshots, outcomes, avoidSiteUrl: s.avoidSiteUrl, rpcUrl: s.rpcUrl, warningModel },
      { mode: "public", publicWatch, validate: validateToken, ip, allow: (kind) => allowed(ip, kind === "brief" ? 30 : 10) });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    return transport.handleRequest(req, res);
  }

  // Ask Sentinel to watch tokens for everyone (the website's form). Same limits as the MCP tool.
  if (p === "/api/watch" && req.method === "POST") {
    const body = await readBody(req, 4096).catch(() => null);
    let mints: unknown;
    try { mints = body === null ? null : JSON.parse(body).mints; } catch { mints = null; }
    if (!Array.isArray(mints) || !mints.length || mints.length > 5 || !mints.every((m) => typeof m === "string" && MINT.test(m))) return send(res, 400, { error: "Send {\"mints\": [up to 5 Solana token addresses]}." });
    const r = await publicWatch.add(mints as string[], clientIp(req), validateToken);
    return send(res, 200, { ...r, message: describeAdd(r) });
  }

  if (req.method !== "GET") return send(res, 405, { error: "GET only" });

  if (p === "/api/health") return send(res, 200, { ok: true, cluster: s.cluster, recording: !!walletAddress, wallet: walletAddress, thresholdsAsOf: thresholds?.asOf ?? null, watching: wl.list().length, publicWatch: publicWatch.status(), checkHours, scorecardDate: archive.dates()[0] ?? null, telegramBot: !!bot }, OPEN);

  if (p === "/api/scorecard") {
    const date = url.searchParams.get("date");
    if (date !== null) {
      if (!DATE.test(date)) return send(res, 400, { error: "Give a date as YYYY-MM-DD." }, OPEN);
      const text = archive.text(date);
      if (text === null) return send(res, 404, { error: "No scorecard for that date." }, OPEN);
      // The exact bytes that were hashed: SHA-256 of this body is the hash in the memo.
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "public, max-age=86400, immutable", "x-sha256": sha256Hex(text), ...OPEN });
      return res.end(text);
    }
    const latest = archive.dates()[0];
    if (!latest) return send(res, 503, { error: "Today's scorecard is being prepared. Try again in a few minutes." }, { "retry-after": "120", ...OPEN });
    const text = archive.text(latest)!;
    const rec = archive.record(latest);
    const history = archive.dates().map((d) => { const r = archive.record(d); return { date: d, sha256: r?.sha256 ?? null, memo: r?.memo ?? null, signature: r?.signature ?? null, explorerUrl: r?.explorerUrl ?? null, recordedAt: r?.recordedAt ?? null, json: `/api/scorecard?date=${d}` }; });
    return send(res, 200, { date: latest, sha256: sha256Hex(text), memo: rec?.memo ?? null, record: rec ? { signature: rec.signature, cluster: rec.cluster, explorerUrl: rec.explorerUrl, recordedAt: rec.recordedAt, pending: !!rec.pending, note: rec.note } : null, json: `/api/scorecard?date=${latest}`, history, scorecard: JSON.parse(text) }, { "cache-control": "public, max-age=300", ...OPEN });
  }

  if (p === "/api/models") return send(res, 200, models.list().map((m) => ({ ...m, json: `/api/models/${m.sha256}` })), { "cache-control": "public, max-age=300", ...OPEN });
  const model = p.match(/^\/api\/models\/([0-9a-f]{64})$/);
  if (model) {
    const text = models.text(model[1]!);
    if (text === null) return send(res, 404, { error: "No model with that hash." }, OPEN);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "public, max-age=86400, immutable", ...OPEN });
    return res.end(text);
  }

  if (p === "/api/brief") {
    const mint = url.searchParams.get("mint") ?? "";
    if (!MINT.test(mint)) return send(res, 400, { error: "Give a Solana token address." });
    if (!allowed(clientIp(req), 30)) return send(res, 429, { error: "Too many briefs this hour. Try again later." });
    const b = await buildBrief(cg, avoid, mint, { thresholds, avoidSiteUrl: s.avoidSiteUrl, repeatWinners, warningModel });
    if (!b.token.name && !b.facts.length) return send(res, 404, { error: "CoinGecko has no on-chain data for that address." });
    attachChanges(snapshots, b);
    return send(res, 200, b, { "cache-control": "private, max-age=60" });
  }

  if (p === "/api/replay") {
    const mint = url.searchParams.get("mint") ?? "";
    if (!MINT.test(mint)) return send(res, 400, { error: "Give a Solana token address." });
    if (!thresholds) return send(res, 503, { error: "No thresholds loaded, so there is nothing to replay." });
    const hit = replayCache.get(mint);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return send(res, 200, hit.body, { "cache-control": "public, max-age=3600" });
    if (!allowed(clientIp(req), 10)) return send(res, 429, { error: "Too many replays this hour. Try again later." });
    const info: any = (await cg.tokenInfo(mint).catch(() => null))?.data?.data?.attributes ?? null;
    if (!info) return send(res, 404, { error: "CoinGecko has no on-chain data for that address." });
    const h = await fetchHistory(cg, mint, info.coingecko_coin_id ?? null);
    if (!h || h.price.size < 15) return send(res, 404, { error: "Not enough daily price history to replay (at least 15 days needed)." });
    const r = replay(h.price, h.sol, thresholds);
    const inStudy = study && mint in study.tokens ? { collapseDay: study.tokens[mint] ?? null, asOf: study.asOf } : null;
    const body = {
      token: { mint, name: info.name ?? null, symbol: info.symbol ?? null }, priceSource: h.source, thresholdsAsOf: thresholds.asOf,
      rulesUsed: REPLAY_RULES.map((k) => ({ key: k, label: thresholds.rules[k]?.label ?? k, threshold: thresholds.rules[k]?.threshold ?? null })),
      rulesSkipped: SKIPPED_RULES, runUpDays: RUN_UP_DAYS, followDays: FOLLOW_DAYS, inStudy, generatedAt: new Date().toISOString(),
      receipts: h.receipts, ...r,
    };
    replayCache.set(mint, { at: Date.now(), body });
    if (replayCache.size > 200) replayCache.delete(replayCache.keys().next().value!);
    return send(res, 200, body, { "cache-control": "public, max-age=3600" });
  }

  if (p === "/api/holdings") {
    const wallet = url.searchParams.get("wallet") ?? "";
    if (!MINT.test(wallet)) return send(res, 400, { error: "Give a Solana wallet address." });
    if (!allowed(clientIp(req), 10)) return send(res, 429, { error: "Too many requests this hour." });
    const r: any = (await cg.walletBalances(wallet)).data;
    const rows: any[] = r?.data?.attributes?.balances ?? [];
    const tokens = rows
      .map((x: any) => ({ mint: x.address, symbol: x.symbol ?? null, name: x.name ?? null, valueUsd: Number(x.value_usd ?? 0) }))
      .filter((x) => x.mint && MINT.test(x.mint) && !SKIP_HOLDINGS.has(x.mint))
      .sort((a, b) => b.valueUsd - a.valueUsd)
      .slice(0, 25);
    return send(res, 200, { wallet, tokens });
  }

  if (p === "/api/watchlist") return send(res, 200, wl.list().map((e) => ({ mint: e.mint, addedBy: e.source === "public" ? "visitor" : "sentinel", expiresAt: e.expiresAt ?? null, lastCheckedAt: e.lastCheckedAt ?? null, lastDecision: e.lastDecision ?? null })), { "cache-control": "public, max-age=60" });

  if (p === "/api/warnings") {
    const list = wl.warnings().sort((a, b) => b.warning.issuedAt.localeCompare(a.warning.issuedAt));
    return send(res, 200, list.map((w) => ({ fingerprint: w.fingerprint, mint: w.warning.mint, symbol: w.warning.symbol, issuedAt: w.warning.issuedAt, reasons: w.warning.reasons, solana: w.record ? { signature: w.record.signature, cluster: w.record.cluster, explorerUrl: w.record.explorerUrl, memo: w.record.memo } : null })), { "cache-control": "public, max-age=60", ...OPEN });
  }

  if (p === "/api/outcomes") {
    if (!allowed(clientIp(req), 60)) return send(res, 429, { error: "Too many requests this hour." });
    const list = wl.warnings().sort((a, b) => b.warning.issuedAt.localeCompare(a.warning.issuedAt));
    return send(res, 200, await outcomes.forWarnings(list), { "cache-control": "public, max-age=600" });
  }

  const one = p.match(/^\/api\/warnings\/([0-9a-f]{64})$/);
  if (one) {
    const w = wl.warnings().find((x) => x.fingerprint === one[1]);
    if (!w) return send(res, 404, { error: "No warning with that fingerprint." }, OPEN);
    // ?canonical=1: the exact text that was hashed (SHA-256 of this body = the fingerprint).
    if (url.searchParams.get("canonical") === "1") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "public, max-age=86400, immutable", ...OPEN });
      return res.end(canonicalJson(w.warning));
    }
    // Recompute so a reader can see the stored warning still matches its fingerprint.
    return send(res, 200, { ...w, fingerprintMatches: fingerprint(w.warning) === w.fingerprint }, OPEN);
  }

  if (p.startsWith("/api/")) return send(res, 404, { error: "Not found" });
  return serveStatic(p, res);
}

createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError && err.status === 404 ? 404 : 502;
    console.error("request failed:", req.url, err instanceof HttpError ? `${err.status} ${err.url}` : err);
    if (!res.headersSent) send(res, status, { error: status === 404 ? "Not found at CoinGecko." : "Data source error. Try again shortly." });
  });
}).listen(port, () => console.log(`Sentinel listening on ${port}; cluster ${s.cluster}; recording ${walletAddress ? "on (" + walletAddress + ")" : "off"}; watching ${wl.list().length}; telegram alerts ${telegram ? "on" : "off"}; telegram bot ${bot ? "on" : "off"}`));

// ---- Scheduled check ----
let running = false;
async function scheduledCheck() {
  if (running) return;
  running = true;
  const started = Date.now();
  try {
    const expired = wl.expirePublic();
    if (expired.length) console.log(`visitor-added tokens expired: ${expired.length}`);
    const r = await runCheck({ cg, avoid, thresholds, watchlist: wl, record: !!s.walletSecret, solana: { rpcUrl: s.rpcUrl, cluster: s.cluster, walletSecret: s.walletSecret }, avoidSiteUrl: s.avoidSiteUrl, notify: telegram ? (w) => postToTelegram(w, telegram) : undefined, warningModel });
    const counts = r.briefs.reduce<Record<string, number>>((m, b) => ((m[b.decision] = (m[b.decision] ?? 0) + 1), m), {});
    console.log(`check done in ${Math.round((Date.now() - started) / 1000)}s: ${JSON.stringify(counts)}; new warnings ${r.issued.length}`);
    for (const w of r.issued) console.log(`  warning ${w.fingerprint.slice(0, 16)} ${w.warning.symbol}: ${w.record?.explorerUrl ?? w.recordError ?? "not recorded"}`);
  } catch (err) {
    console.error("check failed:", err);
  } finally {
    running = false;
  }
}
if (process.env.SENTINEL_DISABLE_SCHEDULE !== "1") {
  setTimeout(scheduledCheck, 30_000);
  setInterval(scheduledCheck, checkHours * 3600_000);
}

// ---- Daily scorecard: built once per UTC day, its hash recorded on Solana at most once per date ----
let scoring = false;
async function scorecardStep() {
  if (scoring) return;
  scoring = true;
  try {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    // Give CoinGecko half an hour after midnight UTC to finish yesterday's daily candle.
    if (!archive.has(date) && now.getUTCHours() === 0 && now.getUTCMinutes() < 30) return;
    const r = await dailyScorecard({
      archive, date, chain: memoChain,
      build: async () => {
        const warnings = wl.warnings().map((w) => ({ fingerprint: w.fingerprint, mint: w.warning.mint, symbol: w.warning.symbol, issuedAt: w.warning.issuedAt }));
        const nowMs = Date.now();
        const series = await loadSeries(cg, [...wl.list().map((e) => e.mint), ...warnings.map((w) => w.mint)], nowMs);
        return buildScorecard({ date, generatedAt: new Date(nowMs).toISOString(), nowMs, warnings, series, models: models.list() });
      },
    });
    if (r.result.action !== "already_recorded") console.log(`scorecard ${r.date} ${r.sha256.slice(0, 16)}: ${r.result.action}${r.result.record.explorerUrl ? " " + r.result.record.explorerUrl : ""}${r.result.error ? " (" + r.result.error + ")" : ""}`);
  } catch (err) {
    console.error("scorecard failed:", err instanceof HttpError ? `${err.status} ${err.url}` : (err as Error)?.message ?? err);
  } finally {
    scoring = false;
  }
}
if (process.env.SENTINEL_DISABLE_SCORECARD !== "1") {
  setTimeout(scorecardStep, Number(process.env.SENTINEL_SCORECARD_DELAY_MS ?? 90_000));
  setInterval(scorecardStep, 15 * 60_000);
}
