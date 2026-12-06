/**
 * Visitors (through the website API or the hosted MCP server) can add tokens to
 * Sentinel's public watchlist, within limits:
 *   - each person: PUBLIC_LIMITS.perPersonPerDay adds per UTC day (re-adding one
 *     already added by a visitor renews its 30 days and counts as an add);
 *   - everyone together: PUBLIC_LIMITS.perDay new tokens per UTC day;
 *   - at most PUBLIC_LIMITS.maxPublic visitor-added tokens on the list at once;
 *   - each visitor-added token drops off after PUBLIC_LIMITS.days unless re-added.
 * The operator's tokens never count and never expire. A token is only accepted if
 * CoinGecko has on-chain data for it on Solana.
 * "A person" is a salted SHA-256 of their IP address: the address itself is never
 * stored, the salt stays on the server, and the counts are kept for the current
 * UTC day only.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Watchlist } from "./watchlist.js";

export const PUBLIC_LIMITS = { perPersonPerDay: 3, perDay: 20, maxPublic: 100, days: 30 };
export type Limits = typeof PUBLIC_LIMITS;
export type Validate = (mint: string) => Promise<{ ok: true; symbol: string | null } | { ok: false; reason: string }>;
export interface AddResult {
  added: { mint: string; symbol: string | null; until: string }[];
  renewed: { mint: string; until: string }[];
  alreadyWatched: string[];
  refused: { mint: string; reason: string }[];
  remainingToday: number;
}
interface DayLog { day: string; total: number; byPerson: Record<string, number> }

export class PublicWatch {
  private readonly logFile: string;
  private readonly saltFile: string;
  constructor(private readonly wl: Watchlist, private readonly dir: string, private readonly limits: Limits = PUBLIC_LIMITS) {
    this.logFile = join(dir, "public-adds.json");
    this.saltFile = join(dir, "public-adds.salt");
  }

  private salt(): string {
    if (!existsSync(this.saltFile)) { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.saltFile, randomBytes(32).toString("hex"), { mode: 0o600 }); }
    return readFileSync(this.saltFile, "utf8").trim();
  }
  person(ip: string): string { return createHash("sha256").update(`${this.salt()}:${ip}`).digest("hex").slice(0, 24); }

  private log(now: Date): DayLog {
    const day = now.toISOString().slice(0, 10);
    try { const l = JSON.parse(readFileSync(this.logFile, "utf8")) as DayLog; if (l.day === day) return l; } catch { /* new day or no file */ }
    return { day, total: 0, byPerson: {} };
  }
  private saveLog(l: DayLog) { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.logFile, JSON.stringify(l)); }

  status(now = new Date()) {
    const l = this.log(now);
    return { limits: this.limits, today: { added: l.total, left: Math.max(0, this.limits.perDay - l.total) }, visitorTokens: this.wl.list().filter((e) => e.source === "public").length };
  }

  async add(mints: string[], ip: string, validate: Validate, now = new Date()): Promise<AddResult> {
    const who = this.person(ip);
    const log = this.log(now);
    const until = new Date(now.getTime() + this.limits.days * 86400_000).toISOString();
    const out: AddResult = { added: [], renewed: [], alreadyWatched: [], refused: [], remainingToday: 0 };
    for (const mint of [...new Set(mints)]) {
      const entry = this.wl.list().find((e) => e.mint === mint);
      if (entry && entry.source !== "public") { out.alreadyWatched.push(mint); continue; }
      if ((log.byPerson[who] ?? 0) >= this.limits.perPersonPerDay) { out.refused.push({ mint, reason: `limit reached: ${this.limits.perPersonPerDay} adds per person per day` }); continue; }
      if (entry) {
        this.wl.addPublic(mint, until, now);
        log.byPerson[who] = (log.byPerson[who] ?? 0) + 1;
        out.renewed.push({ mint, until });
        continue;
      }
      if (log.total >= this.limits.perDay) { out.refused.push({ mint, reason: `limit reached: ${this.limits.perDay} new tokens per day for everyone` }); continue; }
      if (this.wl.list().filter((e) => e.source === "public").length >= this.limits.maxPublic) { out.refused.push({ mint, reason: `the list is full (${this.limits.maxPublic} visitor-added tokens); try again when some expire` }); continue; }
      const v = await validate(mint);
      if (!v.ok) { out.refused.push({ mint, reason: v.reason }); continue; }
      this.wl.addPublic(mint, until, now);
      log.byPerson[who] = (log.byPerson[who] ?? 0) + 1;
      log.total += 1;
      out.added.push({ mint, symbol: v.symbol, until });
    }
    this.saveLog(log);
    out.remainingToday = Math.max(0, Math.min(this.limits.perPersonPerDay - (log.byPerson[who] ?? 0), this.limits.perDay - log.total));
    return out;
  }
}

/** Human-readable summary of an add, for the MCP tool and the API. */
export function describeAdd(r: AddResult): string {
  const lines: string[] = [];
  for (const a of r.added) lines.push(`Watching ${a.symbol ?? a.mint} (${a.mint}) until ${a.until.slice(0, 10)}. New warnings for it are posted to the Sentinel Telegram channel and recorded on Solana.`);
  for (const a of r.renewed) lines.push(`Already on the list from a visitor; renewed until ${a.until.slice(0, 10)}: ${a.mint}`);
  for (const m of r.alreadyWatched) lines.push(`Already on Sentinel's own list: ${m}`);
  for (const x of r.refused) lines.push(`Not added: ${x.mint} (${x.reason})`);
  lines.push(`You can add ${r.remainingToday} more today.`);
  return lines.join("\n");
}
