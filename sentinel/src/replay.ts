/**
 * "Would Sentinel have warned?" Replays a token's daily history one day at a time,
 * giving the rules only what was known on that day, and compares the first day they
 * would have fired with the day the token collapsed (Ledger's definition: at or below
 * 10% of its highest daily price so far).
 *
 * Only price rules can be replayed: CoinGecko's holder history reaches back 30 days,
 * so the holder rule is left out and the page says so.
 */
import { readFileSync, existsSync } from "node:fs";
import { addDays } from "../../engine/src/dates.js";
import type { DailySeries } from "../../engine/src/series.js";
import { COLLAPSE_LINE, evaluateSignals, type Thresholds } from "./signals.js";
import { applyQuietPeriod, type RuleState } from "./watchlist.js";
import type { ReasonItem } from "./brief.js";

export const REPLAY_RULES = ["price_vs_sol_14d", "from_peak_so_far"] as const;
export const SKIPPED_RULES = [{ key: "holders_14d", why: "CoinGecko's holder history reaches back only 30 days, so this rule cannot be replayed." }];
/** A spell of warnings "came true" if the price fell this far within FOLLOW_DAYS of its first day. */
export const FELL = -0.5;
export const FOLLOW_DAYS = 21;

export interface ReplayWarning { day: string; price: number; rules: string[]; beforeCollapse: boolean; lowWithin21: number | null; fell50: boolean | null }
export interface ReplayResult {
  from: string; to: string; days: number;
  peak: { day: string; price: number } | null;
  collapse: { day: string; price: number; peakDay: string } | null;
  /** The earliest warning in the RUN_UP_DAYS before the collapse, and how many days ahead it came. */
  runUp: { day: string; leadDays: number; rules: string[] } | null;
  warnings: ReplayWarning[];
  summary: {
    warnings: number; beforeCollapse: number; afterCollapse: number;
    /** Warnings with a full 21 days after them, and how many of those fell 50%. */
    resolved: number; fell50: number;
    /** Every other day with a full 21 days after it, and how many of those fell 50%. */
    ordinaryDays: number; ordinaryFell50: number;
  };
  points: [string, number, 0 | 1][];
}

export const RUN_UP_DAYS = 30;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * One check a day at 00:00 UTC, using the same quiet period as the live agent
 * (applyQuietPeriod), so a warning here is one the live agent would have issued.
 * The live agent checks every few hours, so it can warn a little earlier than this.
 */
export function replay(price: DailySeries, sol: DailySeries, thresholds: Thresholds): ReplayResult {
  const rules = Object.fromEntries(Object.entries(thresholds.rules).filter(([k]) => (REPLAY_RULES as readonly string[]).includes(k)));
  const t: Thresholds = { ...thresholds, rules };
  const days = [...price.keys()].sort();
  const last = days[days.length - 1] ?? "";
  const lowAfter = (from: string) => {
    const end = addDays(from, FOLLOW_DAYS); let low = Infinity;
    for (const d of days) if (d > from && d <= end) low = Math.min(low, price.get(d)!);
    const p0 = price.get(from)!;
    const change = Number.isFinite(low) ? low / p0 - 1 : null;
    const fell = change !== null && change <= FELL;
    return { change, fell50: fell ? true : end > last ? null : false };
  };
  const points: ReplayResult["points"] = [];
  const warnings: ReplayWarning[] = [];
  let peak: ReplayResult["peak"] = null, collapse: ReplayResult["collapse"] = null;
  let state: Record<string, RuleState> = {};
  let ordinaryDays = 0, ordinaryFell50 = 0;
  for (const d of days) {
    const p = price.get(d)!;
    if (!peak || p > peak.price) peak = { day: d, price: p };
    if (!collapse && peak.price > 0 && p / peak.price - 1 <= COLLAPSE_LINE) collapse = { day: d, price: p, peakDay: peak.day };
    const items: ReasonItem[] = evaluateSignals({ price, volume: null, sol, holders: null, today: d }, t)
      .filter((s) => s.fired)
      .map((s) => ({ rule: s.key, text: s.label, value: s.value, threshold: s.threshold ? { threshold: s.threshold.threshold, direction: s.threshold.direction } : null }));
    const q = applyQuietPeriod(items, state, Date.parse(d + "T00:00:00Z"));
    state = q.rules;
    const after = lowAfter(d);
    if (q.fresh.length) warnings.push({ day: d, price: p, rules: q.fresh.map((f) => f.rule), beforeCollapse: !collapse || collapse.day === d, lowWithin21: after.change, fell50: after.fell50 });
    else if (after.fell50 !== null) { ordinaryDays++; if (after.fell50) ordinaryFell50++; }
    points.push([d, p, q.fresh.length ? 1 : 0]);
  }
  // Warnings issued before a collapse that came later still count as "before".
  for (const w of warnings) w.beforeCollapse = !collapse || w.day <= collapse.day;
  const run = collapse ? warnings.filter((w) => w.day <= collapse!.day && daysBetween(w.day, collapse!.day) <= RUN_UP_DAYS)[0] : undefined;
  const resolved = warnings.filter((w) => w.fell50 !== null);
  return {
    from: days[0] ?? "", to: last, days: days.length, peak, collapse,
    runUp: run && collapse ? { day: run.day, leadDays: daysBetween(run.day, collapse.day), rules: run.rules } : null,
    warnings,
    summary: {
      warnings: warnings.length, beforeCollapse: warnings.filter((w) => w.beforeCollapse).length, afterCollapse: warnings.filter((w) => !w.beforeCollapse).length,
      resolved: resolved.length, fell50: resolved.filter((w) => w.fell50).length, ordinaryDays, ordinaryFell50,
    },
    points,
  };
}

export interface StudyTokens { asOf: string; tokens: Record<string, string | null> }
export function loadStudyTokens(path = "data/study-tokens.json"): StudyTokens | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as StudyTokens) : null;
}
