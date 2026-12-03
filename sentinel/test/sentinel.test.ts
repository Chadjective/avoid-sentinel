import { describe, expect, it } from "vitest";
import { evaluateSignals, type Thresholds } from "../src/signals.js";
import { canonicalJson, fingerprint, memoText, parseMemo, type Warning } from "../src/record.js";
import { newReasons } from "../src/watchlist.js";
import { fromMarketChart } from "../../engine/src/series.js";

const day = (s: string) => Date.parse(`${s}T12:00:00Z`);
const s = (pairs: [string, number][]) => fromMarketChart(pairs.map(([d, v]) => [day(d), v]));
const thresholds: Thresholds = { version: 1, asOf: "2026-12-03", source: "test", leadDays: 7, windowDays: 14, rules: {
  price_vs_sol_14d: { label: "", threshold: -0.15, direction: "below", hitRate: 0.6, falseAlarmRate: 0.2, cases: { collapsed: 10, control: 10 } },
  from_peak_so_far: { label: "", threshold: -0.75, direction: "below", hitRate: 0.6, falseAlarmRate: 0.2, cases: { collapsed: 10, control: 10 } },
} };

describe("signals", () => {
  const sol = s([["2026-11-19", 100], ["2026-12-03", 100]]);
  it("fires when the token falls 20% while SOL is flat", () => {
    const price = s([["2026-11-01", 1.25], ["2026-11-19", 1], ["2026-12-03", 0.8]]);
    const r = evaluateSignals({ price, volume: null, sol, holders: null, today: "2026-12-03" }, thresholds);
    expect(r.find((x) => x.key === "price_vs_sol_14d")!.fired).toBe(true);
    expect(r.find((x) => x.key === "from_peak_so_far")!.fired).toBe(false); // -36% from peak, above -75%
  });
  it("does not warn on a token already past the collapse line", () => {
    const price = s([["2026-01-01", 100], ["2026-11-19", 1], ["2026-12-03", 1]]);
    const f = evaluateSignals({ price, volume: null, sol, holders: null, today: "2026-12-03" }, thresholds).find((x) => x.key === "from_peak_so_far")!;
    expect(f.fired).toBe(false);
    expect(f.note).toMatch(/collapse line/);
  });
  it("never fires without thresholds", () => {
    const price = s([["2026-11-19", 1], ["2026-12-03", 0.1]]);
    expect(evaluateSignals({ price, volume: null, sol, holders: null, today: "2026-12-03" }, null).some((x) => x.fired)).toBe(false);
  });
});

describe("warning record", () => {
  const w: Warning = { version: 1, mint: "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5", symbol: "MEW", issuedAt: "2026-12-03T00:00:00.000Z", reasons: ["x"], signals: [], receipts: [] };
  it("hashes the same warning the same way whatever the key order", () => {
    const shuffled = JSON.parse(JSON.stringify({ receipts: [], signals: [], reasons: ["x"], issuedAt: w.issuedAt, symbol: "MEW", mint: w.mint, version: 1 }));
    expect(canonicalJson(shuffled)).toBe(canonicalJson(w));
    expect(fingerprint(shuffled)).toBe(fingerprint(w));
  });
  it("changes the fingerprint if anything changes", () => {
    expect(fingerprint({ ...w, reasons: ["y"] })).not.toBe(fingerprint(w));
  });
  it("writes and reads back the memo", () => {
    const m = memoText(w);
    expect(m.length).toBeLessThan(566);
    expect(parseMemo(`Program log: Memo (len 128): "${m}"`)).toEqual({ mint: w.mint, fingerprint: fingerprint(w) });
  });
});

describe("watchlist", () => {
  it("treats the same sign with a new figure as not new", () => {
    expect(newReasons(["Holder count change over 14 days: -2.0% (fires below -0.9%)"], ["Holder count change over 14 days: -3.1% (fires below -0.9%)"])).toEqual([]);
    expect(newReasons([], ["Holder count change over 14 days: -3.1%"])).toHaveLength(1);
  });
});
