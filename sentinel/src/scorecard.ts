/**
 * The public scorecard: how Sentinel's own warnings turned out, next to how the
 * same tokens behaved on ordinary days. Sentinel grades itself in public.
 *
 * Price data: CoinGecko on-chain daily candles for each token (USD), one call per
 * token. Only complete days are used (a day's close is known at 00:00 UTC the next day).
 *
 *  - Start point of a warning: the close of the last complete day before the
 *    warning was issued (the warning's UTC day minus one, or the latest earlier
 *    day with trades, at most 3 days earlier).
 *  - 7-day and 21-day change: the close 7 and 21 days after the start point
 *    (the last close on or before that day) against the start close. "Too early"
 *    until that day has closed.
 *  - Fell 50%: any daily close in the 21 days after the start point at or below
 *    half the start close.
 *  - Ordinary days: for every watched token, every day in the last 180 days with
 *    a close and a complete 21-day window after it, except a day used as a
 *    warning's start point for that token. Same rule, same price series.
 *
 * The scorecard is built once per UTC day, saved as canonical JSON (keys sorted,
 * no spaces) and its SHA-256 is recorded on Solana with SPL Memo as
 *   avoid-sentinel-scorecard:v1:<YYYY-MM-DD>:<sha256>
 * The saved file holds only derived figures (percentages, counts, dates) and the
 * receipts of the CoinGecko responses, never raw CoinGecko prices.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { Receipt } from "../../engine/src/receipts.js";
import { canonicalJson as canonicalSorted } from "./record.js";
import { MemoStore, recordOnce, type MemoChain, type MemoRecord, type RecordResult } from "./memoOnce.js";
import type { ModelEntry } from "./models.js";

export const SCORECARD_PREFIX = "avoid-sentinel-scorecard:v1";
export const HORIZONS = [7, 21] as const;
export const DROP = 0.5;
export const WINDOW_DAYS = 21;
export const BASE_DAYS = 180;
/** Warnings with a full 21-day result needed before the two rates are compared at all. */
export const MIN_SAMPLE = 30;
/** A start close more than this many days before the warning day is too stale to use. */
export const MAX_START_GAP_DAYS = 3;
const DAY_MS = 86_400_000;

/** Canonical JSON: keys sorted at every level, no whitespace, only what JSON keeps. */
export function canonicalJson(v: unknown): string {
  return canonicalSorted(JSON.parse(JSON.stringify(v ?? null)));
}
export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export const scorecardMemo = (date: string, hash: string) => `${SCORECARD_PREFIX}:${date}:${hash}`;
export function parseScorecardMemo(text: string): { date: string; sha256: string } | null {
  const m = text.match(/avoid-sentinel-scorecard:v1:(\d{4}-\d{2}-\d{2}):([0-9a-f]{64})/);
  return m ? { date: m[1]!, sha256: m[2]! } : null;
}

// ---------------- dates and closes ----------------

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const addDay = (day: string, n: number) => new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10);
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** A day's close is known once the next day starts. */
const closed = (day: string, nowMs: number) => dayMs(day) + DAY_MS <= nowMs;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export interface Close { day: string; close: number }

/** Complete daily closes from on-chain candles ([seconds, o, h, l, c, v], any order), oldest first. */
export function dailyCloses(list: number[][], nowMs: number): Close[] {
  const byDay = new Map<string, number>();
  for (const c of list) {
    const t = Number(c[0]) * 1000, close = Number(c[4]);
    if (!Number.isFinite(t) || !(close > 0)) continue;
    const day = utcDay(t);
    if (closed(day, nowMs)) byDay.set(day, close);
  }
  return [...byDay].map(([day, close]) => ({ day, close })).sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** The last close on or before `day`. */
export function closeOnOrBefore(closes: Close[], day: string): Close | null {
  let best: Close | null = null;
  for (const c of closes) { if (c.day <= day) best = c; else break; }
  return best;
}

// ---------------- one warning ----------------

export type HorizonResult = { status: "done"; change: number; endDay: string } | { status: "too_early"; readyOn: string } | { status: "no_data" };
export type FellResult = { status: "yes"; day: string; windowComplete: boolean; lowest: number } | { status: "no"; lowest: number } | { status: "too_early"; lowestSoFar: number | null; completeOn: string } | { status: "no_data" };

export interface WarningOutcome {
  fingerprint: string;
  mint: string;
  symbol: string | null;
  issuedAt: string;
  startDay: string | null;
  d7: HorizonResult;
  d21: HorizonResult;
  fell50: FellResult;
  receipt: string | null;
  note: string | null;
}

/** Did any close in (start, start + 21 days] reach half the start close? */
function fellWithin(closes: Close[], start: Close, nowMs: number) {
  const end = addDay(start.day, WINDOW_DAYS);
  let lowest: number | null = null, hit: string | null = null;
  for (const c of closes) {
    if (c.day <= start.day || c.day > end) continue;
    const ch = c.close / start.close - 1;
    if (lowest === null || ch < lowest) lowest = ch;
    if (!hit && c.close <= start.close * DROP) hit = c.day;
  }
  return { hit, lowest, complete: closed(end, nowMs), end };
}

export function warningOutcome(w: { fingerprint: string; mint: string; symbol: string | null; issuedAt: string }, closes: Close[] | null, nowMs: number, receiptId: string | null): WarningOutcome {
  const base = { fingerprint: w.fingerprint, mint: w.mint, symbol: w.symbol, issuedAt: w.issuedAt, receipt: receiptId };
  const none = { ...base, startDay: null, d7: { status: "no_data" } as const, d21: { status: "no_data" } as const, fell50: { status: "no_data" } as const };
  if (!closes) return { ...none, note: "Prices not available from CoinGecko." };
  const dayBefore = addDay(utcDay(Date.parse(w.issuedAt)), -1);
  const start = closeOnOrBefore(closes, dayBefore);
  if (!start || start.day < addDay(dayBefore, -MAX_START_GAP_DAYS)) return { ...none, note: "No daily close in the days before the warning." };
  const horizon = (h: number): HorizonResult => {
    const target = addDay(start.day, h);
    if (!closed(target, nowMs)) return { status: "too_early", readyOn: addDay(target, 1) };
    const end = closeOnOrBefore(closes, target)!;
    return { status: "done", change: r6(end.close / start.close - 1), endDay: end.day };
  };
  const f = fellWithin(closes, start, nowMs);
  const fell50: FellResult = f.hit
    ? { status: "yes", day: f.hit, windowComplete: f.complete, lowest: r6(f.lowest!) }
    : f.complete
      ? { status: "no", lowest: r6(f.lowest ?? 0) }
      : { status: "too_early", lowestSoFar: f.lowest === null ? null : r6(f.lowest), completeOn: addDay(f.end, 1) };
  return { ...base, startDay: start.day, d7: horizon(7), d21: horizon(21), fell50, note: null };
}

// ---------------- ordinary days ----------------

export interface BaseCount { startDays: number; fell: number }

/** Start days from `fromDay` with a complete 21-day window, except `exclude`; how many fell 50%. */
export function baseRate(closes: Close[], fromDay: string, nowMs: number, exclude: Set<string> = new Set()): BaseCount {
  let startDays = 0, fell = 0;
  for (let i = 0; i < closes.length; i++) {
    const s = closes[i]!;
    if (s.day < fromDay || exclude.has(s.day)) continue;
    const end = addDay(s.day, WINDOW_DAYS);
    if (!closed(end, nowMs)) break;
    startDays++;
    for (let j = i + 1; j < closes.length && closes[j]!.day <= end; j++) {
      if (closes[j]!.close <= s.close * DROP) { fell++; break; }
    }
  }
  return { startDays, fell };
}

// ---------------- the scorecard ----------------

export interface Series { closes: Close[]; receipt: Receipt }
export interface ScorecardReceipt { id: string; mint: string; endpoint: string; url: string; fetchedAt: string; bodySha256: string }
export interface Scorecard {
  version: 1;
  date: string;
  generatedAt: string;
  method: Record<string, string | number>;
  warnings: WarningOutcome[];
  comparison: {
    warnings: { total: number; resolved: number; fell: number; rate: number | null; earlyHits: number; tooEarly: number; noData: number };
    ordinaryDays: { tokens: number; startDays: number; fell: number; rate: number | null; fromDay: string; toDay: string };
    minSample: number;
    tooSmall: boolean;
    sentence: string;
  };
  models: ModelEntry[];
  modelRule: string;
  ruleChanges: { from: string; change: string }[];
  receipts: ScorecardReceipt[];
  attribution: string;
}

const pctText = (x: number) => `${(x * 100).toFixed(1)}%`;

export function comparisonSentence(c: { resolved: number; fell: number; rate: number | null; total: number }, base: { startDays: number; fell: number; rate: number | null }): { tooSmall: boolean; sentence: string } {
  const baseText = base.rate === null ? "there are no ordinary days to compare with yet" : `from ordinary days the same tokens fell 50% within 21 days ${pctText(base.rate)} of the time (${base.fell.toLocaleString("en-US")} of ${base.startDays.toLocaleString("en-US")} start days)`;
  if (c.resolved < MIN_SAMPLE) {
    return {
      tooSmall: true,
      sentence: `Too few warnings to judge: ${c.resolved} of ${c.total} warning${c.total === 1 ? " has" : "s have"} a full 21-day result, and at least ${MIN_SAMPLE} are needed before the two rates mean anything. For reference, ${baseText}. Nothing here shows yet whether Sentinel's warnings do better than ordinary days.`,
    };
  }
  const w = c.rate!;
  const head = `Of ${c.resolved} warnings with a full 21-day result, ${c.fell} (${pctText(w)}) were followed by a fall of 50% or more; ${baseText}.`;
  const tail = base.rate === null ? "" : w > base.rate ? " Warnings were followed by such falls more often than ordinary days in this sample; that is a measured difference, not a promise about the next warning." : " Warnings were not followed by such falls more often than ordinary days in this sample.";
  return { tooSmall: false, sentence: head + tail };
}

export const MODEL_RULE = "A registered model is scored only on warnings issued after its registration was confirmed on Solana. Its file and hash were fixed before those warnings existed, so it cannot be fitted to them afterwards.";

export const RULE_CHANGES = [
  { from: "2026-12-06", change: "No measured sign warns once a token has collapsed (on some day at or below 10% of its highest daily price so far). Warnings issued before this date are scored as they were issued." },
];

export function buildScorecard(input: {
  date: string;
  generatedAt: string;
  nowMs: number;
  warnings: { fingerprint: string; mint: string; symbol: string | null; issuedAt: string }[];
  /** Every token in the comparison (the watchlist plus every warned token) with its series, or null when not available. */
  series: Map<string, Series | null>;
  models: ModelEntry[];
}): Scorecard {
  const receipts: ScorecardReceipt[] = [];
  for (const [mint, s] of input.series) if (s) receipts.push({ id: s.receipt.id, mint, endpoint: s.receipt.endpoint, url: s.receipt.url, fetchedAt: s.receipt.fetchedAt, bodySha256: s.receipt.bodySha256 });
  receipts.sort((a, b) => (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));

  const warnings = [...input.warnings]
    .sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : a.fingerprint < b.fingerprint ? -1 : 1))
    .map((w) => { const s = input.series.get(w.mint) ?? null; return warningOutcome(w, s?.closes ?? null, input.nowMs, s?.receipt.id ?? null); });

  const resolved = warnings.filter((w) => (w.fell50.status === "yes" && w.fell50.windowComplete) || w.fell50.status === "no");
  const fell = resolved.filter((w) => w.fell50.status === "yes").length;
  const wStats = {
    total: warnings.length, resolved: resolved.length, fell, rate: resolved.length ? r6(fell / resolved.length) : null,
    earlyHits: warnings.filter((w) => w.fell50.status === "yes" && !w.fell50.windowComplete).length,
    tooEarly: warnings.filter((w) => w.fell50.status === "too_early").length,
    noData: warnings.filter((w) => w.fell50.status === "no_data").length,
  };

  const fromDay = addDay(input.date, -BASE_DAYS);
  const toDay = addDay(input.date, -WINDOW_DAYS - 1);
  const starts = new Map<string, Set<string>>();
  for (const w of warnings) if (w.startDay) (starts.get(w.mint) ?? starts.set(w.mint, new Set()).get(w.mint)!).add(w.startDay);
  let tokens = 0, startDays = 0, baseFell = 0;
  for (const [mint, s] of input.series) {
    if (!s) continue;
    const b = baseRate(s.closes, fromDay, input.nowMs, starts.get(mint));
    if (b.startDays) tokens++;
    startDays += b.startDays; baseFell += b.fell;
  }
  const ordinaryDays = { tokens, startDays, fell: baseFell, rate: startDays ? r6(baseFell / startDays) : null, fromDay, toDay };
  const { tooSmall, sentence } = comparisonSentence(wStats, ordinaryDays);

  return {
    version: 1,
    date: input.date,
    generatedAt: input.generatedAt,
    method: {
      prices: "CoinGecko on-chain daily candles for each token, in USD; complete days only",
      startPoint: `close of the last complete day before the warning (at most ${MAX_START_GAP_DAYS} days earlier)`,
      horizonsDays: "7 and 21: the last close on or before that many days after the start point",
      fell50: `any daily close within ${WINDOW_DAYS} days after the start point at or below ${DROP * 100}% of the start close`,
      warningRate: `only warnings whose ${WINDOW_DAYS}-day window is complete; an early fall is shown but not counted until the window ends`,
      ordinaryDays: `every day with a close in the last ${BASE_DAYS} days and a complete ${WINDOW_DAYS}-day window after it, for every watched token, except days used as a warning's start point; windows of neighbouring days overlap, so they are not independent`,
      minSample: MIN_SAMPLE,
    },
    warnings,
    comparison: { warnings: wStats, ordinaryDays, minSample: MIN_SAMPLE, tooSmall, sentence },
    models: input.models,
    modelRule: MODEL_RULE,
    ruleChanges: RULE_CHANGES,
    receipts,
    attribution: "Data provided by CoinGecko (https://www.coingecko.com/en/api)",
  };
}

// ---------------- the daily archive and record ----------------

export const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ScorecardArchive {
  readonly dir: string;
  readonly records: MemoStore;
  constructor(dataDir: string) {
    this.dir = join(dataDir, "scorecards");
    this.records = new MemoStore(join(dataDir, "scorecard-records.json"));
  }
  has(date: string) { return DATE.test(date) && existsSync(join(this.dir, `${date}.json`)); }
  /** The exact canonical text that was hashed for that date. */
  text(date: string): string | null { return this.has(date) ? readFileSync(join(this.dir, `${date}.json`), "utf8") : null; }
  /** Saves the first scorecard of a date; later ones for the same date are ignored. */
  save(s: Scorecard): string {
    const existing = this.text(s.date);
    if (existing !== null) return existing;
    mkdirSync(this.dir, { recursive: true });
    const text = canonicalJson(s);
    const tmp = join(this.dir, `${s.date}.json.tmp`);
    writeFileSync(tmp, text);
    renameSync(tmp, join(this.dir, `${s.date}.json`));
    return text;
  }
  dates(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).map((f) => f.match(/^(\d{4}-\d{2}-\d{2})\.json$/)?.[1]).filter((d): d is string => !!d).sort().reverse();
  }
  record(date: string): MemoRecord | undefined { return this.records.get(date); }
}

/**
 * The once-per-day step: if today's scorecard is not saved yet, build it (via
 * `build`), save it, then make sure its hash is recorded (at most once per date).
 */
export async function dailyScorecard(args: { archive: ScorecardArchive; date: string; build: () => Promise<Scorecard>; chain: MemoChain | null; now?: () => Date }): Promise<{ date: string; sha256: string; result: RecordResult }> {
  let text = args.archive.text(args.date);
  if (text === null) text = args.archive.save(await args.build());
  const hash = sha256Hex(text);
  const result = await recordOnce({ store: args.archive.records, key: args.date, sha256: hash, memo: scorecardMemo(args.date, hash), chain: args.chain, now: args.now });
  return { date: args.date, sha256: hash, result };
}

/** Load the series for every token: one CoinGecko call each (daily candles), failures as null. */
export async function loadSeries(cg: CoinGecko, mints: string[], nowMs: number): Promise<Map<string, Series | null>> {
  const out = new Map<string, Series | null>();
  for (const mint of [...new Set(mints)].sort()) {
    try {
      const r = await cg.tokenOhlcv(mint, "day", { limit: 1000 });
      out.set(mint, { closes: dailyCloses((r.data as any)?.data?.attributes?.ohlcv_list ?? [], nowMs), receipt: r.receipt });
    } catch {
      out.set(mint, null);
    }
  }
  return out;
}
