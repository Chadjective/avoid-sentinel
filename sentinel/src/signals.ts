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
export interface SignalResult { key: string; label: string; value: number | null; fired: boolean; threshold: Threshold | null; note?: string }

const meanBetween = (s: DailySeries, from: string, to: string) => {
  const v = [...s].filter(([d]) => d >= from && d <= to).map(([, x]) => x);
  return v.length >= 3 ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export const MEASURES: Record<string, { label: string; compute: (i: SignalInputs) => number | null }> = {
  price_vs_sol_14d: { label: "Price move against SOL over 14 days", compute: (i) => windowReturn(i.price, i.sol, addDays(i.today, -14), 14).abnormal },
  from_peak_so_far: {
    label: "Price compared with its highest daily price",
    compute: (i) => { let pk = -Infinity; for (const [, v] of i.price) if (v > pk) pk = v; const p = valueOnOrBefore(i.price, i.today, 1); return p && pk > 0 ? p.value / pk - 1 : null; },
  },
  volume_trend_7d: {
    label: "Trading volume, last 7 days against the 7 before",
    compute: (i) => { if (!i.volume) return null; const a = meanBetween(i.volume, addDays(i.today, -13), addDays(i.today, -7)); const b = meanBetween(i.volume, addDays(i.today, -6), i.today); return a && b !== null && a > 0 ? b / a - 1 : null; },
  },
  holders_14d: { label: "Holder count change over 14 days", compute: (i) => (i.holders ? pctChange(i.holders, i.today, 14, 7) : null) },
};

/** Ledger's collapse definition: at or below 10% of the peak. */
export const COLLAPSE_LINE = -0.9;

export function evaluateSignals(inputs: SignalInputs, thresholds: Thresholds | null): SignalResult[] {
  return Object.entries(MEASURES).map(([key, m]) => {
    const value = m.compute(inputs);
    const t = thresholds?.rules[key] ?? null;
    let fired = value !== null && t !== null && (t.direction === "below" ? value <= t.threshold : value >= t.threshold);
    let note = t ? undefined : "No measured threshold yet; shown for information only";
    // The study measured signs before a collapse. Past the collapse line a warning would be late.
    if (key === "from_peak_so_far" && value !== null && value <= COLLAPSE_LINE) { fired = false; note = "Already past the collapse line (90% below peak)"; }
    return { key, label: m.label, value, fired, threshold: t, note };
  });
}
