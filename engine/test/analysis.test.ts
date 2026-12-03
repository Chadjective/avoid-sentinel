import { describe, expect, it } from "vitest";
import { parseEventDate, addDays, daysBetween } from "../src/dates.js";
import { fromMarketChart, fromOhlcv, fromHoldersChart, pctChange, valueOnOrBefore } from "../src/series.js";
import { windowReturn, studyEvent } from "../src/eventStudy.js";
import { lifecycle } from "../src/lifecycle.js";
import { median, summarize } from "../src/stats.js";

const day = (s: string) => Date.parse(`${s}T12:00:00Z`);
const series = (pairs: [string, number][]) => fromMarketChart(pairs.map(([d, v]) => [day(d), v]));

describe("dates", () => {
  it("only full YYYY-MM-DD dates are day-precise", () => {
    expect(parseEventDate("2025-01-19")).toEqual({ precision: "day", date: "2025-01-19" });
    expect(parseEventDate("2025-01")).toEqual({ precision: "month", date: "2025-01-01" });
    expect(parseEventDate("2025")).toEqual({ precision: "year", date: "2025-01-01" });
    expect(parseEventDate("2025-02-30").precision).toBe("unknown");
    expect(parseEventDate("late 2024").precision).toBe("unknown");
    expect(parseEventDate(undefined).precision).toBe("unknown");
  });
  it("adds and counts days in UTC across month ends", () => {
    expect(addDays("2025-01-30", 3)).toBe("2025-02-02");
    expect(daysBetween("2024-02-28", "2024-03-01")).toBe(2);
  });
});

describe("series", () => {
  it("keeps the last value of each UTC day, in order", () => {
    const s = fromMarketChart([
      [Date.parse("2025-01-02T23:00:00Z"), 2],
      [Date.parse("2025-01-01T01:00:00Z"), 1],
      [Date.parse("2025-01-01T23:00:00Z"), 1.5],
    ]);
    expect([...s]).toEqual([["2025-01-01", 1.5], ["2025-01-02", 2]]);
  });
  it("reads OHLCV closes and holder counts", () => {
    expect(fromOhlcv([[1735689600, 1, 2, 0.5, 1.8, 100]]).get("2025-01-01")).toBe(1.8);
    expect(fromHoldersChart([["2025-01-01T00:00:00.000Z", 10]]).get("2025-01-01")).toBe(10);
  });
  it("falls back to an earlier day only within the allowed gap", () => {
    const s = series([["2025-01-01", 1]]);
    expect(valueOnOrBefore(s, "2025-01-02", 0)).toBeUndefined();
    expect(valueOnOrBefore(s, "2025-01-02", 1)).toEqual({ day: "2025-01-01", value: 1 });
  });
  it("computes percentage change", () => {
    const s = series([["2025-01-01", 100], ["2025-01-08", 80]]);
    expect(pctChange(s, "2025-01-08", 7)).toBeCloseTo(-0.2);
  });
});

describe("event study (worked by hand)", () => {
  // Token 1.00 -> 0.50 over 7 days (-50%); SOL 100 -> 90 (-10%). Abnormal = -50% - (-10%) = -40%.
  const token = series([["2025-01-01", 1.0], ["2025-01-02", 0.9], ["2025-01-08", 0.5]]);
  const sol = series([["2025-01-01", 100], ["2025-01-02", 100], ["2025-01-08", 90]]);
  it("subtracts the benchmark's move", () => {
    const r = windowReturn(token, sol, "2025-01-01", 7);
    expect(r.token).toBeCloseTo(-0.5);
    expect(r.benchmark).toBeCloseTo(-0.1);
    expect(r.abnormal).toBeCloseTo(-0.4);
  });
  it("returns null when the token has no price at either end", () => {
    expect(windowReturn(token, sol, "2024-12-01", 7).abnormal).toBeNull();
  });
  it("keeps the token move when the benchmark is missing, but no abnormal figure", () => {
    const r = windowReturn(token, new Map(), "2025-01-01", 7);
    expect(r.token).toBeCloseTo(-0.5);
    expect(r.abnormal).toBeNull();
  });
  it("studies 1, 7 and 30 days after and 7 days before", () => {
    const r = studyEvent(token, sol, "2025-01-01");
    expect(r.after.map((w) => w.days)).toEqual([1, 7, 30]);
    expect(r.after[0]!.abnormal).toBeCloseTo(-0.1);
    expect(r.after[2]!.abnormal).toBeNull();
  });
});

describe("lifecycle", () => {
  it("finds the peak and the first day at or below 10% of it", () => {
    const s = series([["2025-01-01", 1], ["2025-01-05", 10], ["2025-01-09", 2], ["2025-01-12", 1], ["2025-01-20", 0.5]]);
    const l = lifecycle(s)!;
    expect(l.peakDay).toBe("2025-01-05");
    expect(l.collapseDay).toBe("2025-01-12");
    expect(l.daysFirstToPeak).toBe(4);
    expect(l.daysPeakToCollapse).toBe(7);
    expect(l.fromPeak).toBeCloseTo(-0.95);
  });
  it("reports no collapse when the price never falls that far", () => {
    expect(lifecycle(series([["2025-01-01", 1], ["2025-01-02", 2], ["2025-01-03", 1.5]]))!.collapseDay).toBeNull();
  });
});

describe("stats", () => {
  it("uses medians and flags small groups", () => {
    expect(median([3, 1, 2, 100])).toBe(2.5);
    const s = summarize([-0.1, 0.2, -0.3]);
    expect(s.enough).toBe(false);
    expect(s.shareNegative).toBeCloseTo(2 / 3);
  });
});
