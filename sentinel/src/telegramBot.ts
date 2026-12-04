/**
 * The Telegram bot's direct-message commands, by long polling (getUpdates).
 *
 *   /brief <Solana token address>   a short brief with links to the full brief and its receipts
 *   /start, /help                   how to use it; not financial advice
 *
 * Started by the server only when TELEGRAM_BOT_TOKEN is set. Replies are plain
 * text (no parse mode). In groups only commands addressed to the bot
 * (/brief@<bot username>) are answered; channel posts are ignored. Message text,
 * user ids and chat ids are never logged, and the token is scrubbed from any error.
 *
 * Limits: 5 briefs per Telegram user per hour and a global cap per hour. The
 * address is checked (base58, 32 to 44 characters) before any CoinGecko call.
 */
import type { Brief } from "./brief.js";

export const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const PER_USER_PER_HOUR = 5;
export const GLOBAL_PER_HOUR = 60;
/** Messages older than this (for example queued while the server was down) are skipped. */
export const MAX_AGE_S = 15 * 60;
const HOUR_MS = 3600_000;

export const HELP_TEXT = [
  "AVOID Sentinel checks Solana meme tokens against measured warning signs.",
  "",
  "Send: /brief <token address>",
  "Example: /brief EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  "",
  "You get the verdict, what changed, key facts, and links to the full brief and its receipts (every figure traced to the CoinGecko response it came from).",
  `Limit: ${PER_USER_PER_HOUR} briefs per hour.`,
  "",
  "Measured signs, not predictions. Not financial advice.",
].join("\n");

/** Remove the bot token from any text before it can reach a log. */
export function scrub(text: string, token: string): string {
  let out = text;
  if (token) out = out.split(token).join("<token>");
  return out.replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, "bot<token>");
}

export interface Command { name: "brief" | "start" | "help"; arg: string }

/**
 * The command in a message, or null when the bot should stay silent.
 * Private chats: any of the commands (also a bare token address, read as /brief).
 * Groups: only commands addressed to this bot (/brief@botname).
 */
export function parseCommand(text: string | undefined, chatType: string | undefined, botUsername: string | null): Command | null {
  if (!text) return null;
  const t = text.trim();
  const isPrivate = chatType === "private";
  if (!isPrivate && chatType !== "group" && chatType !== "supergroup") return null;
  const m = t.match(/^\/([A-Za-z_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/);
  if (!m) return isPrivate && MINT.test(t) ? { name: "brief", arg: t } : null;
  const [, cmd, at, rest] = m;
  if (at && (!botUsername || at.toLowerCase() !== botUsername.toLowerCase())) return null;
  if (!isPrivate && !at) return null;
  const name = cmd!.toLowerCase();
  if (name !== "brief" && name !== "start" && name !== "help") return isPrivate ? { name: "help", arg: "" } : null;
  return { name, arg: (rest ?? "").trim() };
}

/** Per-user and global hourly limits, in memory. Keys are never logged. */
export class BotLimiter {
  private users = new Map<string, number[]>();
  private all: number[] = [];
  constructor(private readonly perUser = PER_USER_PER_HOUR, private readonly global = GLOBAL_PER_HOUR, private readonly now: () => number = Date.now) {}
  take(user: string): "ok" | "user" | "global" {
    const t = this.now();
    const mine = (this.users.get(user) ?? []).filter((x) => t - x < HOUR_MS);
    this.all = this.all.filter((x) => t - x < HOUR_MS);
    if (mine.length >= this.perUser) { this.users.set(user, mine); return "user"; }
    if (this.all.length >= this.global) return "global";
    mine.push(t); this.all.push(t); this.users.set(user, mine);
    return "ok";
  }
}

const fmt = (v: unknown, unit?: string) => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (unit === "USD") return n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${n.toPrecision(4)}`;
  if (unit === "%") return `${n.toFixed(1)}%`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
};
const KEY_FACTS = ["price_usd", "change_24h_pct", "holders", "top10_pct", "top_pool_liquidity", "dev_holding_pct"];

/** The short brief as plain text. */
export function briefReply(b: Brief, siteUrl: string): string {
  const verdict = { warning: "WARNING", brief: "Risks noted", quiet: "Nothing flagged" }[b.decision];
  const name = b.token.name ? `${b.token.name}${b.token.symbol ? ` (${b.token.symbol})` : ""}` : "Unknown token";
  const L = [`${verdict}: ${name}`, b.token.mint, `Checked ${b.asOf.slice(0, 16).replace("T", " ")} UTC`];
  const changed = [...b.reasons, ...(b.changes?.changes ?? []).map((c) => c.text)].slice(0, 5);
  L.push("", "What changed:");
  if (changed.length) for (const r of changed) L.push(`- ${r}`);
  else L.push(b.changes ? "- Nothing moved enough to report since Sentinel last looked." : "- Nothing to compare yet: Sentinel had not looked at this token in the past 1 to 24 hours.");
  if (b.risks.length) { L.push("", "Risk flags:"); for (const r of b.risks.slice(0, 4)) L.push(`- ${r.text}`); }
  const watch = [...(b.changes?.watch ?? []), ...(b.repeatWinners?.available ? b.repeatWinners.watch : [])];
  if (watch.length) { L.push("", "Watch (not measured by the study, never a warning on its own):"); for (const w of watch.slice(0, 3)) L.push(`- ${w.label}`); }
  const facts = KEY_FACTS.map((k) => b.facts.find((f) => f.key === k)).filter((f) => !!f);
  if (facts.length) { L.push("", "Key facts:"); for (const f of facts) L.push(`- ${f!.label}: ${fmt(f!.value, f!.unit)}`); }
  if (b.avoid) L.push("", `AVOID.NET: ${b.avoid.url}${b.avoid.trustScore !== null ? ` (trust score ${b.avoid.trustScore}/100)` : ""}`);
  L.push("", `Full brief: ${siteUrl}/#/?mint=${b.token.mint}`);
  L.push(`Receipts (${b.receipts.length}, every figure's source): ${siteUrl}/api/brief?mint=${b.token.mint}`);
  L.push("", "Data provided by CoinGecko. Measured signs, not predictions. Not financial advice.");
  return L.join("\n");
}

export interface BotOptions {
  token: string;
  siteUrl: string;
  /** Build the brief for a valid address (the server's buildBrief + attachChanges). */
  brief: (mint: string) => Promise<Brief>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (msg: string) => void;
  limiter?: BotLimiter;
  pollTimeoutS?: number;
}

export class TelegramBot {
  private offset = 0;
  private stopped = false;
  username: string | null = null;
  private readonly f: typeof fetch;
  private readonly log: (m: string) => void;
  readonly limiter: BotLimiter;
  constructor(private readonly o: BotOptions) {
    this.f = o.fetchImpl ?? fetch;
    this.log = o.log ?? ((m) => console.log(m));
    this.limiter = o.limiter ?? new BotLimiter(PER_USER_PER_HOUR, GLOBAL_PER_HOUR, o.now);
  }

  private async call(method: string, body: Record<string, unknown>, timeoutMs = 20_000): Promise<{ status: number; json: any }> {
    const r = await this.f(`https://api.telegram.org/bot${this.o.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }

  async send(chatId: number | string, text: string, replyTo?: number): Promise<boolean> {
    try {
      const r = await this.call("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, ...(replyTo ? { reply_to_message_id: replyTo, allow_sending_without_reply: true } : {}) });
      if (r.status !== 200) this.log(`telegram bot: reply failed with HTTP ${r.status}`);
      return r.status === 200;
    } catch (e) {
      this.log(`telegram bot: reply failed (${scrub((e as Error)?.name ?? "error", this.o.token)})`);
      return false;
    }
  }

  /** Answer one update. Returns what was done, for tests; nothing about the user is logged. */
  async handle(update: any): Promise<"ignored" | "help" | "bad_address" | "limited" | "brief" | "failed"> {
    const msg = update?.message;
    if (!msg || !msg.chat) return "ignored";
    const nowS = Math.floor((this.o.now ?? Date.now)() / 1000);
    if (typeof msg.date === "number" && nowS - msg.date > MAX_AGE_S) return "ignored";
    const cmd = parseCommand(msg.text, msg.chat.type, this.username);
    if (!cmd) return "ignored";
    const reply = (t: string) => this.send(msg.chat.id, t, msg.chat.type === "private" ? undefined : msg.message_id);
    if (cmd.name !== "brief") { await reply(HELP_TEXT); return "help"; }
    const mint = cmd.arg.split(/\s+/)[0] ?? "";
    if (!MINT.test(mint)) { await reply("That does not look like a Solana token address (base58, 32 to 44 characters).\nSend: /brief <token address>"); return "bad_address"; }
    const lim = this.limiter.take(String(msg.from?.id ?? msg.chat.id));
    if (lim !== "ok") { await reply(lim === "user" ? `Limit reached: ${PER_USER_PER_HOUR} briefs per hour. Try again later, or open ${this.o.siteUrl}/#/?mint=${mint}` : `Sentinel is busy this hour. Open the brief on the web instead: ${this.o.siteUrl}/#/?mint=${mint}`); return "limited"; }
    try {
      const b = await this.o.brief(mint);
      if (!b.token.name && !b.facts.length) { await reply("CoinGecko has no on-chain data for that address."); return "failed"; }
      await reply(briefReply(b, this.o.siteUrl));
      return "brief";
    } catch {
      await reply("The data source did not answer. Try again in a few minutes.");
      return "failed";
    }
  }

  /** One getUpdates round. Returns the HTTP status (0 on a network error). */
  async pollOnce(): Promise<number> {
    let r: { status: number; json: any };
    const timeout = this.o.pollTimeoutS ?? 50;
    try {
      r = await this.call("getUpdates", { offset: this.offset, timeout, allowed_updates: ["message"] }, (timeout + 15) * 1000);
    } catch (e) {
      this.log(`telegram bot: polling failed (${scrub((e as Error)?.name ?? "error", this.o.token)})`);
      return 0;
    }
    if (r.status !== 200 || !r.json?.ok) return r.status || 0;
    for (const u of r.json.result ?? []) {
      if (typeof u.update_id === "number") this.offset = Math.max(this.offset, u.update_id + 1);
      await this.handle(u).catch(() => undefined);
    }
    return 200;
  }

  async init(): Promise<boolean> {
    try {
      const r = await this.call("getMe", {});
      if (r.status !== 200 || !r.json?.ok) { this.log(`telegram bot: getMe failed with HTTP ${r.status}`); return false; }
      this.username = r.json.result?.username ?? null;
      return true;
    } catch (e) {
      this.log(`telegram bot: getMe failed (${scrub((e as Error)?.name ?? "error", this.o.token)})`);
      return false;
    }
  }

  /** Poll until stopped. Backs off after errors (409: another poller or a webhook holds the updates). */
  async run(sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
    while (!this.stopped && !(await this.init())) await sleep(60_000);
    if (this.stopped) return;
    this.log("telegram bot: answering /brief by direct message");
    let lastStatus = 200;
    while (!this.stopped) {
      const st = await this.pollOnce();
      if (st !== 200) {
        if (st !== lastStatus) this.log(st === 409 ? "telegram bot: another poller or a webhook is using this bot (HTTP 409); retrying" : `telegram bot: getUpdates returned ${st || "a network error"}; retrying`);
        await sleep(st === 409 ? 30_000 : 10_000);
      }
      lastStatus = st;
    }
  }

  stop() { this.stopped = true; }
}
