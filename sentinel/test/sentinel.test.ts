import { describe, expect, it } from "vitest";
import { evaluateSignals, type Thresholds } from "../src/signals.js";
import { canonicalJson, fingerprint, memoText, parseMemo, type Warning } from "../src/record.js";
import { applyQuietPeriod, isWorse, QUIET_MS, seedRuleState, shouldWarn, type IssuedWarning, type RuleState } from "../src/watchlist.js";
import type { ReasonItem } from "../src/brief.js";
import { decimalsToSeparate, pct, signalReason } from "../src/wording.js";
import { compareFigures, SnapshotStore, type Snapshot } from "../src/compare.js";
import { candlePoints, outcomeFrom, pointBefore } from "../src/outcomes.js";
import { postToTelegram, telegramConfig, telegramMessage } from "../src/telegram.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Receipt } from "../../engine/src/receipts.js";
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

const T = Date.parse("2026-12-03T12:00:00Z");
const H = 3600_000;
const holders = (value: number): ReasonItem => ({ rule: "holders_14d", text: "x", value, threshold: { threshold: -0.0087, direction: "below" } });

describe("quiet period", () => {
  it("warns the first time a rule fires", () => {
    expect(shouldWarn(holders(-0.012), undefined, T)).toBe(true);
  });
  it("does not repeat a sign that stays on and does not get worse", () => {
    const st: RuleState = { lastFiredAt: new Date(T - 2 * H).toISOString(), lastFiredValue: -0.012, firingAtLastCheck: true };
    expect(shouldWarn(holders(-0.013), st, T)).toBe(false);
    expect(shouldWarn(holders(-0.013), st, T + 3 * 24 * H)).toBe(false);
  });
  it("does not re-fire within 24 hours after clearing, unless worse", () => {
    const st: RuleState = { lastFiredAt: new Date(T - 6 * H).toISOString(), lastFiredValue: -0.012, firingAtLastCheck: false };
    expect(shouldWarn(holders(-0.012), st, T)).toBe(false);
    expect(shouldWarn(holders(-0.012), st, T - 6 * H + QUIET_MS)).toBe(true); // a new episode after the quiet period
    expect(shouldWarn(holders(-0.0175), st, T)).toBe(true); // worse by more than half the threshold
  });
  it("measures 'worse' in the rule's direction with a capped step", () => {
    const t = { threshold: -0.1664, direction: "below" as const };
    expect(isWorse(-0.20, -0.17, t)).toBe(false); // 3 points further: under the 5-point step
    expect(isWorse(-0.23, -0.17, t)).toBe(true);
    expect(isWorse(-0.10, -0.17, t)).toBe(false);
  });
  it("keeps state across checks and only names fresh rules", () => {
    const first = applyQuietPeriod([holders(-0.012)], {}, T);
    expect(first.fresh).toHaveLength(1);
    const second = applyQuietPeriod([holders(-0.0125)], first.rules, T + 6 * H);
    expect(second.fresh).toHaveLength(0);
    const cleared = applyQuietPeriod([], second.rules, T + 12 * H);
    expect(cleared.rules.holders_14d!.firingAtLastCheck).toBe(false);
    expect(applyQuietPeriod([holders(-0.012)], cleared.rules, T + 18 * H).fresh).toHaveLength(0); // back within 24h
    expect(applyQuietPeriod([holders(-0.012)], cleared.rules, T + 25 * H).fresh).toHaveLength(1);
  });
  it("an AVOID.NET event warns once", () => {
    const ev: ReasonItem = { rule: "avoid_event:2026-12-01:abc", text: "New on AVOID.NET", value: null, threshold: null };
    const r = applyQuietPeriod([ev], {}, T);
    expect(applyQuietPeriod([ev], r.rules, T + 48 * H).fresh).toHaveLength(0);
  });
  it("rebuilds state for entries saved before the quiet period existed, so the upgrade does not re-warn", () => {
    const w: IssuedWarning = { fingerprint: "f", record: null, warning: { version: 1, mint: "M", symbol: "S", issuedAt: new Date(T - H).toISOString(), reasons: ["Holder count change over 14 days: -0.9% (fires below -0.9%)", "New on AVOID.NET (2026-12-01): Listed"], signals: [{ key: "holders_14d", value: -0.0089, threshold: -0.0087, direction: "below" }], receipts: [] } };
    const rules = seedRuleState({ mint: "M", addedAt: "", lastReasons: ["Holder count change over 14 days: -0.9% (fires below -0.9%)"] }, [w]);
    expect(rules.holders_14d).toMatchObject({ lastFiredValue: -0.0089, firingAtLastCheck: true });
    expect(Object.keys(rules).some((k) => k.startsWith("avoid_event:2026-12-01:"))).toBe(true);
    expect(applyQuietPeriod([holders(-0.009)], rules, T).fresh).toHaveLength(0);
  });
});

describe("warning wording", () => {
  it("adds decimals until value and threshold differ", () => {
    expect(decimalsToSeparate(-0.0089, -0.0087)).toBe(2);
    expect(decimalsToSeparate(-0.012, -0.0087)).toBe(1);
    expect(pct(-0.0089, 2)).toBe("\u22120.89%");
  });
  it("says what changed, by how much, since when, against the study threshold", () => {
    const t = { label: "", threshold: -0.0087, direction: "below" as const, hitRate: 0.45, falseAlarmRate: 0.17, cases: { collapsed: 191, control: 106 } };
    const r = signalReason({ key: "holders_14d", label: "", value: -0.0089, fired: true, threshold: t, window: { from: "2026-11-19", to: "2026-12-03", start: 10000, end: 9911 } });
    expect(r).toBe("Holder count fell 0.89% over 14 days, from 10,000 on 2026-11-19 to 9,911 on 2026-12-03 (study threshold \u22120.87%)");
  });
  it("describes the price move against SOL with both legs", () => {
    const t = { label: "", threshold: -0.1664, direction: "below" as const, hitRate: 0.63, falseAlarmRate: 0.28, cases: { collapsed: 1, control: 1 } };
    const r = signalReason({ key: "price_vs_sol_14d", label: "", value: -0.2, fired: true, threshold: t, window: { from: "2026-11-19", to: "2026-12-03", tokenChange: -0.25, solChange: -0.05 } });
    expect(r).toBe("Price fell 20.0% against SOL over 14 days since 2026-11-19 (the token \u221225.0%, SOL \u22125.0%; study threshold \u221216.6%)");
  });
});

const rc = (id: string): Receipt => ({ id, source: "coingecko", endpoint: "token_info", url: "u", fetchedAt: "t", bodySha256: "h", fromCache: false });
const snap = (at: string, f: Partial<Record<"holders" | "top10_pct" | "top_pool_liquidity" | "dev_holding_pct" | "price_usd", number>>, pool = "P1"): Snapshot =>
  ({ at, pool, figures: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { value: v, receipt: rc(k + at) }])) });

describe("change since the last check", () => {
  it("reports changes, and unmeasured rules only as watch items", () => {
    const c = compareFigures(snap("2026-12-03T00:00:00Z", { holders: 1000, top10_pct: 40, top_pool_liquidity: 100000, dev_holding_pct: 5, price_usd: 1 }),
      snap("2026-12-03T06:00:00Z", { holders: 990, top10_pct: 43, top_pool_liquidity: 70000, dev_holding_pct: 4, price_usd: 0.9 }));
    expect(c.changes.find((x) => x.key === "holders")!.change).toBeCloseTo(-0.01);
    expect(c.changes.find((x) => x.key === "top10_pct")!.change).toBeCloseTo(3);
    expect(c.watch.map((w) => w.rule).sort()).toEqual(["developer_share_falling", "liquidity_pulled", "supply_concentrating"]);
  });
  it("does not compare liquidity across different pools", () => {
    const c = compareFigures(snap("2026-12-03T00:00:00Z", { top_pool_liquidity: 100000 }, "P1"), snap("2026-12-03T06:00:00Z", { top_pool_liquidity: 10 }, "P2"));
    expect(c.watch).toHaveLength(0);
    expect(c.note).toMatch(/pool changed/);
  });
  it("stores snapshots, returns one at least an hour old, and drops any over 24 hours", () => {
    const st = new SnapshotStore(mkdtempSync(join(tmpdir(), "snap-")));
    st.record("M", snap(new Date(T - 30 * H).toISOString(), { holders: 1 }), T - 30 * H);
    st.record("M", snap(new Date(T - 6 * H).toISOString(), { holders: 2 }), T - 6 * H);
    st.record("M", snap(new Date(T - 10 * 60_000).toISOString(), { holders: 3 }), T - 10 * 60_000);
    expect(st.previous("M", T)!.figures.holders!.value).toBe(2);
    expect(st.previous("M", T + 24 * H)).toBeNull();
  });
});

describe("price after a warning", () => {
  const hour = (iso: string, close: number) => [Date.parse(iso) / 1000, close, close, close, close, 0];
  const now = Date.parse("2026-12-04T10:30:00Z");
  it("uses the last hourly close before the warning, never one after", () => {
    const pts = candlePoints([hour("2026-12-03T10:00:00Z", 1), hour("2026-12-03T11:00:00Z", 2)], 3600_000, now);
    expect(pointBefore(pts, Date.parse("2026-12-03T11:30:00Z"))).toEqual({ time: "2026-12-03T11:00:00.000Z", usd: 1 });
  });
  it("computes the change in dollars and against SOL", () => {
    const tok = candlePoints([hour("2026-12-03T10:00:00Z", 1), hour("2026-12-04T10:00:00Z", 0.5)], 3600_000, now);
    const sol: [number, number][] = [[Date.parse("2026-12-03T11:00:00Z"), 100], [Date.parse("2026-12-04T10:25:00Z"), 80]];
    const o = outcomeFrom({ fingerprint: "f", mint: "M", issuedAt: "2026-12-03T11:30:00Z" }, tok, sol, []);
    expect(o.change).toBeCloseTo(-0.5);
    expect(o.vsSol).toBeCloseTo(0.5 / 0.8 - 1);
    expect(o.latest!.token.time).toBe("2026-12-04T10:30:00.000Z"); // the open candle, capped at now
  });
  it("says so when nothing traded after the warning", () => {
    const tok = candlePoints([hour("2026-12-03T10:00:00Z", 1)], 3600_000, now);
    const o = outcomeFrom({ fingerprint: "f", mint: "M", issuedAt: "2026-12-03T11:30:00Z" }, tok, [[0, 1], [now, 1]], []);
    expect(o.change).toBeNull();
    expect(o.note).toMatch(/No trades/);
  });
});

describe("telegram", () => {
  const w: IssuedWarning = { fingerprint: "f", record: { signature: "sig", cluster: "mainnet-beta", explorerUrl: "https://explorer.solana.com/tx/sig", memo: "m" }, warning: { version: 1, mint: "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5", symbol: "A<B", issuedAt: "t", reasons: ["Holder count fell 1.2%"], signals: [], receipts: [] } };
  it("does nothing unless both settings are present", () => {
    expect(telegramConfig({})).toBeNull();
    expect(telegramConfig({ TELEGRAM_BOT_TOKEN: "x" })).toBeNull();
    expect(telegramConfig({ TELEGRAM_BOT_TOKEN: "x", TELEGRAM_CHAT_ID: "1" })).toMatchObject({ chatId: "1" });
  });
  it("names the reasons, the Sentinel brief and the Solana record", () => {
    const m = telegramMessage(w, "https://s.example");
    expect(m).toContain("A&lt;B");
    expect(m).toContain("Holder count fell 1.2%");
    expect(m).toContain("https://s.example/#/?mint=MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5");
    expect(m).toContain("https://explorer.solana.com/tx/sig");
  });
  it("never logs the token when posting fails", async () => {
    const logged: string[] = [];
    const orig = console.error; console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try {
      await postToTelegram(w, { token: "SECRET123", chatId: "1", siteUrl: "x" }, (async () => { throw new Error("fetch to https://api.telegram.org/botSECRET123 failed"); }) as any);
      await postToTelegram(w, { token: "SECRET123", chatId: "1", siteUrl: "x" }, (async () => new Response("no", { status: 401 })) as any);
    } finally { console.error = orig; }
    expect(logged).toHaveLength(2);
    expect(logged.join(" ")).not.toContain("SECRET123");
  });
});
