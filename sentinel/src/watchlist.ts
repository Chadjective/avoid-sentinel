/**
 * The watchlist and the agent's run: brief every watched token, issue a warning
 * only when there is a new reason, record its fingerprint on Solana if a wallet
 * is configured, and keep every warning on disk.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { AvoidClient } from "../../engine/src/avoid.js";
import { buildBrief, type Brief, type ReasonItem, type WarningModelSource } from "./brief.js";
import { MEASURES, type Thresholds } from "./signals.js";
import { attachChanges, SnapshotStore } from "./compare.js";
import { avoidEventKey } from "./wording.js";
import { fingerprint, keypairFromSecret, recordOnSolana, warningFromBrief, type Recorded, type Warning } from "./record.js";

/** Per rule: when it last went into a warning, at what figure, and whether it was firing at the last check. */
export interface RuleState { lastFiredAt: string; lastFiredValue: number | null; firingAtLastCheck: boolean }
/** `source: "public"` = added by a visitor (capped, expires at `expiresAt`); absent = the operator's list, kept until removed. */
export interface WatchEntry { mint: string; addedAt: string; source?: "public"; expiresAt?: string; lastCheckedAt?: string; lastDecision?: string; lastReasons?: string[]; rules?: Record<string, RuleState> }
export interface IssuedWarning { fingerprint: string; warning: Warning; record: Recorded | null; recordError?: string }

export class Watchlist {
  private readonly file: string;
  constructor(readonly dir: string) { this.file = join(dir, "watchlist.json"); }
  list(): WatchEntry[] { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : []; }
  save(entries: WatchEntry[]) { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.file, JSON.stringify(entries, null, 1)); }
  add(mints: string[], now = new Date()) {
    const e = this.list(); for (const m of mints) if (!e.some((x) => x.mint === m)) e.push({ mint: m, addedAt: now.toISOString() });
    this.save(e); return e;
  }
  remove(mint: string) { this.save(this.list().filter((x) => x.mint !== mint)); }
  /** Add a visitor's token, or push back the expiry of one a visitor added before. Never touches operator entries. */
  addPublic(mint: string, expiresAt: string, now = new Date()) {
    const e = this.list(); const found = e.find((x) => x.mint === mint);
    if (!found) e.push({ mint, addedAt: now.toISOString(), source: "public", expiresAt });
    else if (found.source === "public") found.expiresAt = expiresAt;
    this.save(e);
  }
  /** Drop visitor-added tokens past their expiry. Their warnings are kept. */
  expirePublic(now = new Date()): string[] {
    const e = this.list(); const gone = e.filter((x) => x.source === "public" && x.expiresAt && Date.parse(x.expiresAt) <= now.getTime());
    if (gone.length) this.save(e.filter((x) => !gone.includes(x)));
    return gone.map((x) => x.mint);
  }
  saveWarning(w: IssuedWarning) {
    const d = join(this.dir, "warnings"); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `${w.fingerprint}.json`), JSON.stringify(w, null, 1));
  }
  warnings(): IssuedWarning[] {
    const d = join(this.dir, "warnings"); if (!existsSync(d)) return [];
    return readdirSync(d).filter((f: string) => f.endsWith(".json")).map((f: string) => JSON.parse(readFileSync(join(d, f), "utf8")));
  }
}

/** The quiet period: a rule does not warn again for the same token within this long unless it gets worse. */
export const QUIET_MS = 24 * 3600_000;

/**
 * How much further past its last warned figure a sign must move to count as
 * "worse": half the threshold's size, at most 5 percentage points.
 * (Holders, threshold -0.87%: a further 0.43 points. Price against SOL, -16.6%: 5 points.)
 */
export function worseStep(threshold: number): number {
  return Math.min(0.5 * Math.abs(threshold), 0.05);
}

export function isWorse(value: number | null, prev: number | null, t: { threshold: number; direction: "below" | "above" }): boolean {
  if (value === null || prev === null) return false;
  const step = worseStep(t.threshold);
  return t.direction === "below" ? value <= prev - step : value >= prev + step;
}

/**
 * Should this firing rule go into a new warning?
 *  - never warned for this token: yes
 *  - worse than when it last warned (by worseStep): yes, at any time
 *  - it had cleared at the last check and its last warning is 24 hours old or more: yes (a new episode)
 *  - otherwise (still on, or back within 24 hours, and not worse): no
 * AVOID.NET events have one key per event, so each event warns once.
 */
export function shouldWarn(item: ReasonItem, state: RuleState | undefined, now: number): boolean {
  if (!state) return true;
  if (item.threshold && isWorse(item.value, state.lastFiredValue, item.threshold)) return true;
  return !state.firingAtLastCheck && now - Date.parse(state.lastFiredAt) >= QUIET_MS;
}

/** Apply the quiet period to one check: which reasons are fresh, and the rule state to keep. */
export function applyQuietPeriod(items: ReasonItem[], rules: Record<string, RuleState>, now: number): { fresh: ReasonItem[]; rules: Record<string, RuleState> } {
  const fresh = items.filter((i) => shouldWarn(i, rules[i.rule], now));
  const next: Record<string, RuleState> = {};
  const firing = new Set(items.map((i) => i.rule));
  for (const [k, st] of Object.entries(rules)) {
    // Keep a rule's history through the quiet period, and AVOID events for 30 days so they never repeat.
    const keep = firing.has(k) || now - Date.parse(st.lastFiredAt) < (k.startsWith("avoid_event:") ? 31 * 24 * 3600_000 : QUIET_MS * 7);
    if (keep) next[k] = { ...st, firingAtLastCheck: firing.has(k) };
  }
  for (const i of fresh) next[i.rule] = { lastFiredAt: new Date(now).toISOString(), lastFiredValue: i.value, firingAtLastCheck: true };
  return { fresh, rules: next };
}

/**
 * Entries saved before the quiet period existed only kept the last check's reason
 * lines. Rebuild their rule state from the latest stored warning for the token,
 * so the upgrade does not re-issue warnings that were already sent.
 */
export function seedRuleState(e: WatchEntry, warnings: IssuedWarning[]): Record<string, RuleState> {
  const latest = warnings.filter((w) => w.warning.mint === e.mint).sort((a, b) => b.warning.issuedAt.localeCompare(a.warning.issuedAt));
  const rules: Record<string, RuleState> = {};
  const was = (label: string) => (e.lastReasons ?? []).some((r) => r.startsWith(label));
  for (const w of latest.reverse()) {
    for (const s of w.warning.signals) rules[s.key] = { lastFiredAt: w.warning.issuedAt, lastFiredValue: s.value, firingAtLastCheck: was(MEASURES[s.key]?.label ?? s.key) };
    for (const r of w.warning.reasons) {
      const m = r.match(/^New on AVOID\.NET \((\d{4}-\d{2}-\d{2})\): (.*)$/s);
      if (m) rules[avoidEventKey(m[1]!, m[2]!)] = { lastFiredAt: w.warning.issuedAt, lastFiredValue: null, firingAtLastCheck: true };
    }
  }
  return rules;
}

export async function runCheck(deps: { cg: CoinGecko; avoid: AvoidClient; thresholds: Thresholds | null; watchlist: Watchlist; solana?: { rpcUrl: string; cluster: string; walletSecret: string | null }; record: boolean; avoidSiteUrl?: string; now?: () => number; notify?: (w: IssuedWarning) => Promise<unknown>; warningModel?: WarningModelSource }) {
  const entries = deps.watchlist.list();
  const briefs: Brief[] = [];
  const issued: IssuedWarning[] = [];
  const snapshots = new SnapshotStore(deps.watchlist.dir);
  const stored = entries.some((e) => !e.rules) ? deps.watchlist.warnings() : [];
  for (const e of entries) {
    const b = attachChanges(snapshots, await buildBrief(deps.cg, deps.avoid, e.mint, { thresholds: deps.thresholds, avoidSiteUrl: deps.avoidSiteUrl, now: deps.now, warningModel: deps.warningModel }));
    briefs.push(b);
    const now = Date.parse(b.asOf);
    const { fresh, rules } = applyQuietPeriod(b.reasonItems, e.rules ?? seedRuleState(e, stored), now);
    if (fresh.length) {
      const warning = warningFromBrief(b, fresh.map((f) => f.rule));
      const out: IssuedWarning = { fingerprint: fingerprint(warning), warning, record: null };
      if (deps.record && deps.solana?.walletSecret) {
        try { out.record = await recordOnSolana(warning, { rpcUrl: deps.solana.rpcUrl, cluster: deps.solana.cluster, payer: keypairFromSecret(deps.solana.walletSecret) }); }
        catch (err) { out.recordError = String((err as Error).message ?? err); }
      }
      deps.watchlist.saveWarning(out);
      issued.push(out);
      if (deps.notify) await deps.notify(out).catch(() => undefined);
    }
    e.lastCheckedAt = b.asOf; e.lastDecision = b.decision;
    e.lastReasons = b.reasons;
    e.rules = rules;
  }
  deps.watchlist.save(entries);
  return { briefs, issued };
}
