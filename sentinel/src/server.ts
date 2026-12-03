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
const checkHours = Number(process.env.SENTINEL_CHECK_HOURS ?? 6);
const walletAddress = s.walletSecret ? keypairFromSecret(s.walletSecret).publicKey.toBase58() : null;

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

const clientIp = (req: IncomingMessage) => String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "?").split(",")[0]!.trim();

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://local");
  const p = url.pathname;
  if (req.method !== "GET") return send(res, 405, { error: "GET only" });

  if (p === "/api/health") return send(res, 200, { ok: true, cluster: s.cluster, recording: !!walletAddress, wallet: walletAddress, thresholdsAsOf: thresholds?.asOf ?? null, watching: wl.list().length, checkHours });

  if (p === "/api/brief") {
    const mint = url.searchParams.get("mint") ?? "";
    if (!MINT.test(mint)) return send(res, 400, { error: "Give a Solana token address." });
    if (!allowed(clientIp(req), 30)) return send(res, 429, { error: "Too many briefs this hour. Try again later." });
    const b = await buildBrief(cg, avoid, mint, { thresholds, avoidSiteUrl: s.avoidSiteUrl, repeatWinners });
    if (!b.token.name && !b.facts.length) return send(res, 404, { error: "CoinGecko has no on-chain data for that address." });
    attachChanges(snapshots, b);
    return send(res, 200, b, { "cache-control": "private, max-age=60" });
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

  if (p === "/api/watchlist") return send(res, 200, wl.list().map((e) => ({ mint: e.mint, lastCheckedAt: e.lastCheckedAt ?? null, lastDecision: e.lastDecision ?? null })), { "cache-control": "public, max-age=60" });

  if (p === "/api/warnings") {
    const list = wl.warnings().sort((a, b) => b.warning.issuedAt.localeCompare(a.warning.issuedAt));
    return send(res, 200, list.map((w) => ({ fingerprint: w.fingerprint, mint: w.warning.mint, symbol: w.warning.symbol, issuedAt: w.warning.issuedAt, reasons: w.warning.reasons, solana: w.record ? { signature: w.record.signature, cluster: w.record.cluster, explorerUrl: w.record.explorerUrl, memo: w.record.memo } : null })), { "cache-control": "public, max-age=60" });
  }

  if (p === "/api/outcomes") {
    if (!allowed(clientIp(req), 60)) return send(res, 429, { error: "Too many requests this hour." });
    const list = wl.warnings().sort((a, b) => b.warning.issuedAt.localeCompare(a.warning.issuedAt));
    return send(res, 200, await outcomes.forWarnings(list), { "cache-control": "public, max-age=600" });
  }

  const one = p.match(/^\/api\/warnings\/([0-9a-f]{64})$/);
  if (one) {
    const w = wl.warnings().find((x) => x.fingerprint === one[1]);
    if (!w) return send(res, 404, { error: "No warning with that fingerprint." });
    // Recompute so a reader can see the stored warning still matches its fingerprint.
    return send(res, 200, { ...w, fingerprintMatches: fingerprint(w.warning) === w.fingerprint });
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
}).listen(port, () => console.log(`Sentinel listening on ${port}; cluster ${s.cluster}; recording ${walletAddress ? "on (" + walletAddress + ")" : "off"}; watching ${wl.list().length}; telegram ${telegram ? "on" : "off"}`));

// ---- Scheduled check ----
let running = false;
async function scheduledCheck() {
  if (running) return;
  running = true;
  const started = Date.now();
  try {
    const r = await runCheck({ cg, avoid, thresholds, watchlist: wl, record: !!s.walletSecret, solana: { rpcUrl: s.rpcUrl, cluster: s.cluster, walletSecret: s.walletSecret }, avoidSiteUrl: s.avoidSiteUrl, notify: telegram ? (w) => postToTelegram(w, telegram) : undefined });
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
