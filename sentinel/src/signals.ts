/**
 * The measured warning signs. Each one is computed the same way Long Tail
 * Ledger's signal study computed it, so a threshold from the study means the
 * same thing here. Thresholds live in data/thresholds.json (from the study);
 * without that file a signal is reported as a figure but never fires.
 */
import { readFileSync, existsSync } from "node:fs";
import { addDays } from "../../engine/src/dates.js";
import { windowReturn } from "../../engine/src/eventStudy.js";
import { pctChange, valueOnOrBefore, type DailySeries } from "../../engine/src/series.js";

export interface Threshold { label: string; threshold: number; direction: "below" | "above"; hitRate: number; falseAlarmRate: number; cases: { collapsed: number; control: number } }
export interface Thresholds { version: number; asOf: string; source: string; leadDays: number; windowDays: number; rules: Record<string, Threshold> }

export function loadThresholds(path = "data/thresholds.json"): Thresholds | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Thresholds) : null;
}

export interface SignalInputs { price: DailySeries; volume: DailySeries | null; sol: DailySeries; holders: DailySeries | null; today: string }
export interface SignalResult {
  key: string; label: string; value: number | null; fired: boolean; threshold: Threshold | null; note?: string;
  /** The window the value was measured over: first and last day, and the figures at each end where they help explain it. */
  window?: { from: string; to: string; start?: number; end?: number; tokenChange?: number | null; solChange?: number | null };
}

const meanBetween = (s: DailySeries, from: string, to: string) => {
  const v = [...s].filter(([d]) => d >= from && d <= to).map(([, x]) => x);
  return v.length >= 3 ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

type Measured = { value: number | null; window?: SignalResult["window"] };

export const MEASURES: Record<string, { label: string; compute: (i: SignalInputs) => Measured }> = {
  price_vs_sol_14d: {
    label: "Price move against SOL over 14 days",
    compute: (i) => {
      const w = windowReturn(i.price, i.sol, addDays(i.today, -14), 14);
      return { value: w.abnormal, window: w.from && w.to ? { from: w.from, to: w.to, tokenChange: w.token, solChange: w.benchmark } : undefined };
    },
  },
  from_peak_so_far: {
    label: "Price compared with its highest daily price",
    compute: (i) => {
      let pk = -Infinity, pkDay = "";
      for (const [d, v] of i.price) if (d <= i.today && v > pk) { pk = v; pkDay = d; }
      const p = valueOnOrBefore(i.price, i.today, 1);
      return p && pk > 0 ? { value: p.value / pk - 1, window: { from: pkDay, to: p.day, start: pk, end: p.value } } : { value: null };
    },
  },
  volume_trend_7d: {
    label: "Trading volume, last 7 days against the 7 before",
    compute: (i) => {
      if (!i.volume) return { value: null };
      const a = meanBetween(i.volume, addDays(i.today, -13), addDays(i.today, -7)); const b = meanBetween(i.volume, addDays(i.today, -6), i.today);
      return { value: a && b !== null && a > 0 ? b / a - 1 : null, window: { from: addDays(i.today, -13), to: i.today } };
    },
  },
  holders_14d: {
    label: "Holder count change over 14 days",
    compute: (i) => {
      if (!i.holders) return { value: null };
      const end = valueOnOrBefore(i.holders, i.today, 7);
      const start = valueOnOrBefore(i.holders, addDays(i.today, -14), 7);
      // Same figure as pctChange(holders, today, 14, 7), with the two ends kept for the wording.
      const value = pctChange(i.holders, i.today, 14, 7);
      return { value, window: end && start ? { from: start.day, to: end.day, start: start.value, end: end.value } : undefined };
    },
  },
};

/** Ledger's collapse definition: at or below 10% of the peak. */
export const COLLAPSE_LINE = -0.9;

/**
 * Rule change, 2026-12-06: once a token has collapsed (on some day at or below 10% of its
 * highest daily price so far), no measured sign fires again. The study measured only the run-up
 * to a collapse, and replays showed most warnings came after it (a token 90% down keeps
 * "falling against SOL"), which is noise. The brief still says it has collapsed.
 */
export const COLLAPSED_SILENCES_SIGNALS_FROM = "2026-12-06";

/** The first day on or before `today` at or below 10% of the highest daily price so far, or null. */
export function collapsedBy(price: DailySeries, today: string): string | null {
  let pk = 0;
  for (const [d, v] of [...price].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (d > today) break;
    if (v > pk) pk = v;
    if (pk > 0 && v / pk - 1 <= COLLAPSE_LINE) return d;
  }
  return null;
}

export function evaluateSignals(inputs: SignalInputs, thresholds: Thresholds | null): SignalResult[] {
  const collapsed = collapsedBy(inputs.price, inputs.today) !== null;
  return Object.entries(MEASURES).map(([key, m]) => {
    const { value, window } = m.compute(inputs);
    const t = thresholds?.rules[key] ?? null;
    let fired = value !== null && t !== null && (t.direction === "below" ? value <= t.threshold : value >= t.threshold);
    let note = t ? undefined : "No measured threshold yet; shown for information only";
    // The study measured signs before a collapse. Past the collapse line a warning would be late.
    if (key === "from_peak_so_far" && value !== null && value <= COLLAPSE_LINE) { fired = false; note = "Already past the collapse line (90% below peak)"; }
    else if (collapsed && fired) { fired = false; note = "Not warned: the token has already collapsed (it fell 90% below its highest daily price)"; }
    return { key, label: m.label, value, fired, threshold: t, note, window };
  });
}
