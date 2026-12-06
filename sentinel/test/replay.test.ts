import { describe, expect, it } from "vitest";
import { addDays } from "../../engine/src/dates.js";
import { replay } from "../src/replay.js";
import type { Thresholds } from "../src/signals.js";

const T: Thresholds = {
  version: 1, asOf: "2026-12-03", source: "test", leadDays: 7, windowDays: 14,
  rules: {
    price_vs_sol_14d: { label: "Price move against SOL over 14 days", threshold: -0.1664, direction: "below", hitRate: 0.6, falseAlarmRate: 0.3, cases: { collapsed: 1, control: 1 } },
    from_peak_so_far: { label: "Price compared with its highest daily price", threshold: -0.7778, direction: "below", hitRate: 0.6, falseAlarmRate: 0.2, cases: { collapsed: 1, control: 1 } },
    holders_14d: { label: "Holder count change over 14 days", threshold: -0.0087, direction: "below", hitRate: 0.4, falseAlarmRate: 0.2, cases: { collapsed: 1, control: 1 } },
  },
};
const START = "2025-01-01";
const series = (prices: number[]) => new Map(prices.map((p, i) => [addDays(START, i), p] as [string, number]));
const flat = (n: number, v = 100) => Array.from({ length: n }, () => v);

describe("replay", () => {
  it("a flat token never warns and never collapses", () => {
    const r = replay(series(flat(120)), series(flat(120)), T);
    expect(r.warnings).toHaveLength(0);
    expect(r.collapse).toBeNull();
    expect(r.summary.ordinaryDays).toBe(120 - 21);
    expect(r.summary.ordinaryFell50).toBe(0);
  });

  it("warns in the run-up to a collapse and counts the lead in days", () => {
    // 60 flat days, then a steady 5% daily fall: against flat SOL it fires within days,
    // and it crosses 90% below the peak about 45 days in.
    const p = [...flat(60), ...Array.from({ length: 80 }, (_, i) => 100 * 0.95 ** (i + 1))];
    const r = replay(series(p), series(flat(p.length)), T);
    expect(r.collapse).not.toBeNull();
    expect(r.runUp).not.toBeNull();
    expect(r.runUp!.day < r.collapse!.day).toBe(true);
    expect(r.runUp!.leadDays).toBeGreaterThan(0);
    expect(r.summary.beforeCollapse).toBeGreaterThan(0);
  });

  it("uses only past data: adding later days never changes an earlier warning", () => {
    const base = [...flat(40), ...Array.from({ length: 30 }, (_, i) => 100 * 0.93 ** (i + 1))];
    const longer = [...base, ...Array.from({ length: 40 }, (_, i) => 20 + i)];
    const a = replay(series(base), series(flat(base.length)), T);
    const b = replay(series(longer), series(flat(longer.length)), T);
    const days = (r: ReturnType<typeof replay>) => r.warnings.map((w) => `${w.day}:${w.rules.join("+")}`);
    expect(days(b).slice(0, days(a).length)).toEqual(days(a));
  });

  it("applies the live quiet period: a rule that stays on warns once, not every day", () => {
    const p = [...flat(30), ...Array.from({ length: 30 }, () => 70)];
    const r = replay(series(p), series(flat(p.length)), T);
    const vsSol = r.warnings.filter((w) => w.rules.includes("price_vs_sol_14d"));
    expect(vsSol.length).toBe(1);
  });

  it("marks a warning too recent when its 21 days have not passed", () => {
    const p = [...flat(40), ...Array.from({ length: 10 }, () => 80)];
    const r = replay(series(p), series(flat(p.length)), T);
    expect(r.warnings.length).toBeGreaterThan(0);
    expect(r.warnings.at(-1)!.fell50).toBeNull();
  });

  it("never replays the holder rule", () => {
    const p = [...flat(60), ...Array.from({ length: 60 }, (_, i) => 100 * 0.9 ** (i + 1))];
    const r = replay(series(p), series(flat(p.length)), T);
    expect(r.warnings.flatMap((w) => w.rules)).not.toContain("holders_14d");
  });

  it("sends no warning once the token is already 90% below its peak", () => {
    const p = [...flat(40), ...Array.from({ length: 20 }, (_, i) => 100 * 0.85 ** (i + 1)), ...Array.from({ length: 60 }, (_, i) => 3 * 0.98 ** i)];
    const r = replay(series(p), series(flat(p.length)), T);
    expect(r.collapse).not.toBeNull();
    expect(r.summary.afterCollapse).toBe(0);
  });
});
