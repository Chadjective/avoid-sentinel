/**
 * The watchlist and the agent's run: brief every watched token, issue a warning
 * only when there is a new reason, record its fingerprint on Solana if a wallet
 * is configured, and keep every warning on disk.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { AvoidClient } from "../../engine/src/avoid.js";
import { buildBrief, type Brief } from "./brief.js";
import type { Thresholds } from "./signals.js";
import { fingerprint, keypairFromSecret, recordOnSolana, warningFromBrief, type Recorded, type Warning } from "./record.js";

export interface WatchEntry { mint: string; addedAt: string; lastCheckedAt?: string; lastDecision?: string; lastReasons?: string[] }
export interface IssuedWarning { fingerprint: string; warning: Warning; record: Recorded | null; recordError?: string }

export class Watchlist {
  private readonly file: string;
  constructor(private readonly dir: string) { this.file = join(dir, "watchlist.json"); }
  list(): WatchEntry[] { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : []; }
  save(entries: WatchEntry[]) { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.file, JSON.stringify(entries, null, 1)); }
  add(mints: string[], now = new Date()) {
    const e = this.list(); for (const m of mints) if (!e.some((x) => x.mint === m)) e.push({ mint: m, addedAt: now.toISOString() });
    this.save(e); return e;
  }
  remove(mint: string) { this.save(this.list().filter((x) => x.mint !== mint)); }
  saveWarning(w: IssuedWarning) {
    const d = join(this.dir, "warnings"); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `${w.fingerprint}.json`), JSON.stringify(w, null, 1));
  }
  warnings(): IssuedWarning[] {
    const d = join(this.dir, "warnings"); if (!existsSync(d)) return [];
    return readdirSync(d).filter((f: string) => f.endsWith(".json")).map((f: string) => JSON.parse(readFileSync(join(d, f), "utf8")));
  }
}

/** Reasons that were not part of the last warning for this token. */
export function newReasons(prev: string[] | undefined, now: string[]): string[] {
  const key = (r: string) => r.replace(/: [-+]?[\d.]+%.*$/, ""); // same sign, different figure = not new
  const old = new Set((prev ?? []).map(key));
  return now.filter((r) => !old.has(key(r)));
}

export async function runCheck(deps: { cg: CoinGecko; avoid: AvoidClient; thresholds: Thresholds | null; watchlist: Watchlist; solana?: { rpcUrl: string; cluster: string; walletSecret: string | null }; record: boolean; avoidSiteUrl?: string }) {
  const entries = deps.watchlist.list();
  const briefs: Brief[] = [];
  const issued: IssuedWarning[] = [];
  for (const e of entries) {
    const b = await buildBrief(deps.cg, deps.avoid, e.mint, { thresholds: deps.thresholds, avoidSiteUrl: deps.avoidSiteUrl });
    briefs.push(b);
    const fresh = b.decision === "warning" ? newReasons(e.lastReasons, b.reasons) : [];
    if (fresh.length) {
      const warning = warningFromBrief(b);
      const out: IssuedWarning = { fingerprint: fingerprint(warning), warning, record: null };
      if (deps.record && deps.solana?.walletSecret) {
        try { out.record = await recordOnSolana(warning, { rpcUrl: deps.solana.rpcUrl, cluster: deps.solana.cluster, payer: keypairFromSecret(deps.solana.walletSecret) }); }
        catch (err) { out.recordError = String((err as Error).message ?? err); }
      }
      deps.watchlist.saveWarning(out);
      issued.push(out);
    }
    e.lastCheckedAt = b.asOf; e.lastDecision = b.decision;
    e.lastReasons = b.decision === "warning" ? b.reasons : [];
  }
  deps.watchlist.save(entries);
  return { briefs, issued };
}
