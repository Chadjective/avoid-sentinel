/**
 * The "Compare" step: what changed since Sentinel last looked at a token.
 *
 * Each brief stores a few key figures (holders, top-10 share, liquidity in the
 * largest pool, developer share, price) with their receipts. The next brief of
 * the same token shows the change since then. Three of the spec's rules that the
 * study never measured (liquidity pulled, supply concentrating, developer wallet
 * selling) are reported here as "watch" items, labelled as not measured by the
 * study. They never trigger a warning or a Solana record on their own.
 *
 * Stored figures come from CoinGecko, so anything older than 24 hours is dropped.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Receipt } from "../../engine/src/receipts.js";
import { pct } from "./wording.js";
import { snapshotOf, type Brief } from "./brief.js";

export const SNAPSHOT_MAX_AGE_MS = 24 * 3600_000;
/** A previous look must be at least this old to count as "the last check". */
export const MIN_COMPARE_GAP_MS = 60 * 60_000;
/** Don't store a new snapshot more often than this per token. */
const MIN_STORE_GAP_MS = 30 * 60_000;
const MAX_PER_TOKEN = 60;

export const FIGURES = {
  holders: { label: "Holders", unit: "count" },
  top10_pct: { label: "Top-10 wallets' share of supply", unit: "points" },
  top_pool_liquidity: { label: "Liquidity in the largest pool", unit: "usd" },
  dev_holding_pct: { label: "Developer wallet's share of supply", unit: "points" },
  price_usd: { label: "Price", unit: "usd" },
} as const;
export type FigureKey = keyof typeof FIGURES;

export interface Snapshot { at: string; pool: string | null; figures: Partial<Record<FigureKey, { value: number; receipt: Receipt }>> }

export interface Change { key: FigureKey; label: string; from: number; to: number; change: number; unit: string; text: string; receipts: Receipt[] }
export interface WatchItem { rule: string; label: string; text: string; cutoff: string; receipts: Receipt[]; /** Where to read more (e.g. the token on Repeat Winners). */ link?: string }
export interface Changes { since: string; changes: Change[]; watch: WatchItem[]; note?: string }

/**
 * Sentinel's own cut-offs for the unmeasured rules. They are not from the study
 * (it had no data for them) and only ever produce a "watch" line.
 */
export const WATCH_RULES = {
  liquidity_pulled: { label: "Liquidity pulled", cutoff: 0.2, describe: "largest pool's liquidity down 20% or more since the last check" },
  supply_concentrating: { label: "Supply concentrating", cutoff: 2, describe: "top-10 share up 2 percentage points or more since the last check" },
  developer_share_falling: { label: "Developer wallet's share falling", cutoff: 0.5, describe: "developer wallet's share down 0.5 percentage points or more since the last check" },
} as const;

const usd = (n: number) => (Math.abs(n) >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : `$${n.toPrecision(4)}`);
const fmt = (k: FigureKey, v: number) => (FIGURES[k].unit === "usd" ? usd(v) : FIGURES[k].unit === "points" ? `${v.toFixed(2)}%` : Math.round(v).toLocaleString("en-US"));

export function compareFigures(prev: Snapshot, cur: Snapshot): Changes {
  const changes: Change[] = [];
  for (const k of Object.keys(FIGURES) as FigureKey[]) {
    const a = prev.figures[k], b = cur.figures[k];
    if (!a || !b) continue;
    // Liquidity is only comparable for the same pool.
    if (k === "top_pool_liquidity" && prev.pool && cur.pool && prev.pool !== cur.pool) continue;
    const points = FIGURES[k].unit === "points";
    const change = points ? b.value - a.value : a.value === 0 ? 0 : b.value / a.value - 1;
    const delta = points ? `${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(2)} points` : pct(change, Math.abs(change) < 0.001 && change !== 0 ? 3 : 1);
    changes.push({ key: k, label: FIGURES[k].label, from: a.value, to: b.value, change, unit: FIGURES[k].unit, text: `${FIGURES[k].label}: ${fmt(k, a.value)} → ${fmt(k, b.value)} (${delta})`, receipts: [a.receipt, b.receipt] });
  }
  const by = (k: FigureKey) => changes.find((c) => c.key === k);
  const watch: WatchItem[] = [];
  const liq = by("top_pool_liquidity");
  if (liq && liq.change <= -WATCH_RULES.liquidity_pulled.cutoff)
    watch.push({ rule: "liquidity_pulled", label: WATCH_RULES.liquidity_pulled.label, text: `Liquidity in the largest pool fell ${pct(liq.change, 1, false)} since ${prev.at} (${fmt("top_pool_liquidity", liq.from)} → ${fmt("top_pool_liquidity", liq.to)})`, cutoff: WATCH_RULES.liquidity_pulled.describe, receipts: liq.receipts });
  const top = by("top10_pct");
  if (top && top.change >= WATCH_RULES.supply_concentrating.cutoff)
    watch.push({ rule: "supply_concentrating", label: WATCH_RULES.supply_concentrating.label, text: `The top 10 wallets' share rose ${top.change.toFixed(2)} percentage points since ${prev.at} (${top.from.toFixed(2)}% → ${top.to.toFixed(2)}%)`, cutoff: WATCH_RULES.supply_concentrating.describe, receipts: top.receipts });
  const dev = by("dev_holding_pct");
  if (dev && -dev.change >= WATCH_RULES.developer_share_falling.cutoff)
    watch.push({ rule: "developer_share_falling", label: WATCH_RULES.developer_share_falling.label, text: `The developer wallet's share of supply fell ${(-dev.change).toFixed(2)} percentage points since ${prev.at} (${dev.from.toFixed(2)}% → ${dev.to.toFixed(2)}%)`, cutoff: WATCH_RULES.developer_share_falling.describe, receipts: dev.receipts });
  const poolChanged = !!(prev.pool && cur.pool && prev.pool !== cur.pool);
  return { since: prev.at, changes, watch, note: poolChanged ? "The largest pool changed since the last check, so liquidity is not compared." : undefined };
}

/** Per-token snapshots on disk, none older than 24 hours. */
export class SnapshotStore {
  private readonly file: string;
  constructor(private readonly dir: string) { this.file = join(dir, "snapshots.json"); }
  private read(now: number): Record<string, Snapshot[]> {
    let all: Record<string, Snapshot[]> = {};
    try { if (existsSync(this.file)) all = JSON.parse(readFileSync(this.file, "utf8")); } catch { all = {}; }
    for (const m of Object.keys(all)) {
      all[m] = (all[m] ?? []).filter((s) => now - Date.parse(s.at) < SNAPSHOT_MAX_AGE_MS);
      if (!all[m]!.length) delete all[m];
    }
    return all;
  }
  private write(all: Record<string, Snapshot[]>) {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(all));
    renameSync(tmp, this.file);
  }
  /** The most recent snapshot at least an hour old (and under 24 hours old). */
  previous(mint: string, now = Date.now()): Snapshot | null {
    const list = this.read(now)[mint] ?? [];
    return [...list].reverse().find((s) => now - Date.parse(s.at) >= MIN_COMPARE_GAP_MS) ?? null;
  }
  record(mint: string, snap: Snapshot, now = Date.now()) {
    const all = this.read(now);
    const list = all[mint] ?? [];
    const last = list.at(-1);
    if (last && Date.parse(snap.at) - Date.parse(last.at) < MIN_STORE_GAP_MS) { this.write(all); return; }
    all[mint] = [...list, snap].slice(-MAX_PER_TOKEN);
    this.write(all);
  }
}

/**
 * Compare a fresh brief with Sentinel's last look at the token, store the new
 * figures, and attach the changes. Watch items can turn a quiet brief into
 * "risks noted"; they never make a warning.
 */
export function attachChanges(store: SnapshotStore, b: Brief, now = Date.parse(b.asOf)): Brief {
  const cur = snapshotOf(b);
  const prev = store.previous(b.token.mint, now);
  b.changes = prev ? compareFigures(prev, cur) : null;
  if (b.changes) for (const c of b.changes.changes) for (const r of c.receipts) if (!b.receipts.some((x) => x.id === r.id)) b.receipts.push(r);
  if (b.decision === "quiet" && b.changes?.watch.length) b.decision = "brief";
  if (Object.keys(cur.figures).length) store.record(b.token.mint, cur, now);
  return b;
}
