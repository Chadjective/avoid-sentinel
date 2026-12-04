import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseRate, buildScorecard, canonicalJson, closeOnOrBefore, comparisonSentence, dailyCloses, dailyScorecard, MIN_SAMPLE, parseScorecardMemo, ScorecardArchive, scorecardMemo, sha256Hex, warningOutcome, type Close, type Series } from "../src/scorecard.js";
import { MemoStore, recordOnce, type MemoChain } from "../src/memoOnce.js";
import { modelMemo, ModelRegistry, parseModelMemo, prepareModel, registerModel } from "../src/models.js";
import type { Receipt } from "../../engine/src/receipts.js";

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const addDay = (d: string, n: number) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
/** Daily closes from a start day, one per day. */
const series = (from: string, values: number[]): Close[] => values.map((close, i) => ({ day: addDay(from, i), close }));
const receipt: Receipt = { id: "r1", source: "coingecko", endpoint: "token_ohlcv", url: "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/X/ohlcv/day?limit=1000", fetchedAt: "2026-12-04T00:40:00.000Z", bodySha256: "a".repeat(64), fromCache: false };
const tmp = () => mkdtempSync(join(tmpdir(), "sentinel-score-"));

/** A fake chain that records what was sent; can fail the send or report a status. */
function fakeChain(opts: { failSend?: boolean; status?: "confirmed" | "expired" | "unknown" } = {}) {
  const sent: string[] = [];
  let n = 0;
  const chain: MemoChain = {
    cluster: "devnet",
    async prepare(memo) {
      const signature = `sig${++n}`;
      return { signature, lastValidBlockHeight: 100, send: async () => { if (opts.failSend) throw new Error("timeout from https://rpc.example/?api-key=SECRET"); sent.push(memo); } };
    },
    async status() { return opts.status ?? "unknown"; },
  };
  return { chain, sent, prepared: () => n };
}

describe("daily closes", () => {
  it("keeps complete days only and sorts oldest first", () => {
    const now = ms("2026-12-04") + 5 * 3600_000;
    const list = [[ms("2026-12-04") / 1000, 1, 1, 1, 9, 1], [ms("2026-12-03") / 1000, 1, 1, 1, 3, 1], [ms("2026-12-02") / 1000, 1, 1, 1, 2, 1], [ms("2026-12-01") / 1000, 1, 1, 1, 0, 1]];
    expect(dailyCloses(list, now)).toEqual([{ day: "2026-12-02", close: 2 }, { day: "2026-12-03", close: 3 }]);
  });
  it("finds the last close on or before a day", () => {
    const c = [{ day: "2026-11-01", close: 1 }, { day: "2026-11-05", close: 2 }];
    expect(closeOnOrBefore(c, "2026-11-04")).toEqual({ day: "2026-11-01", close: 1 });
    expect(closeOnOrBefore(c, "2026-10-31")).toBeNull();
  });
});

describe("warning outcome", () => {
  const w = { fingerprint: "f".repeat(64), mint: "M", symbol: "TOK", issuedAt: "2026-11-01T10:00:00Z" };
  // Start close is 2026-10-31 (the day before the warning) = 100.
  const closes = series("2026-10-20", [...Array(11).fill(100), 100, 90, 80, 70, 60, 55, 52, 48, 60, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70]);
  it("measures 7- and 21-day changes from the close before the warning", () => {
    const o = warningOutcome(w, closes, ms("2026-12-01"), "r1");
    expect(o.startDay).toBe("2026-10-31");
    expect(o.d7).toEqual({ status: "done", change: -0.52, endDay: "2026-11-07" });
    expect(o.d21).toEqual({ status: "done", change: -0.3, endDay: "2026-11-21" });
  });
  it("counts a fall of 50% at any close within 21 days, even if the price recovers", () => {
    const o = warningOutcome(w, closes, ms("2026-12-01"), "r1");
    expect(o.fell50).toEqual({ status: "yes", day: "2026-11-07", windowComplete: true, lowest: -0.52 });
  });
  it("includes warnings that were wrong", () => {
    const flat = series("2026-10-20", Array(40).fill(100).map((v, i) => v - i * 0.1));
    const o = warningOutcome(w, flat, ms("2026-12-10"), "r1");
    expect(o.fell50.status).toBe("no");
    expect(o.d21.status).toBe("done");
  });
  it("says too early before the 7- and 21-day closes exist", () => {
    const early = closes.filter((c) => c.day <= "2026-11-04");
    const o = warningOutcome(w, early, ms("2026-11-05") + 3600_000, "r1");
    expect(o.d7).toEqual({ status: "too_early", readyOn: "2026-11-08" });
    expect(o.d21).toEqual({ status: "too_early", readyOn: "2026-11-22" });
    expect(o.fell50.status).toBe("too_early");
  });
  it("shows an early fall but marks the window as still open", () => {
    const o = warningOutcome(w, closes, ms("2026-11-10"), "r1");
    expect(o.fell50).toMatchObject({ status: "yes", windowComplete: false });
    expect(o.d21.status).toBe("too_early");
  });
  it("gives no data when there is no close shortly before the warning", () => {
    expect(warningOutcome(w, series("2026-10-01", [1, 1]), ms("2026-12-01"), "r1").note).toMatch(/No daily close/);
    expect(warningOutcome(w, null, ms("2026-12-01"), null).fell50.status).toBe("no_data");
  });
});

describe("base rate from ordinary days", () => {
  it("counts start days with a complete 21-day window and the share that fell 50%", () => {
    // 30 days: a halving on day 25. Start days with a closed window: days 0..7 (now = day 30 00:00 means day 29 is closed).
    const c = series("2026-01-01", Array.from({ length: 30 }, (_, i) => (i >= 25 ? 40 : 100)));
    const r = baseRate(c, "2026-01-01", ms("2026-01-30"));
    expect(r.startDays).toBe(8); // day i needs day i+21 closed: i+21 <= 28
    expect(r.fell).toBe(4); // start days 4..7 see day 25 (40 <= 50) within 21 days
  });
  it("leaves out warning start days and days before the window", () => {
    const c = series("2026-01-01", Array(40).fill(10));
    const all = baseRate(c, "2026-01-01", ms("2026-02-10"));
    const some = baseRate(c, "2026-01-05", ms("2026-02-10"), new Set(["2026-01-06"]));
    expect(all.startDays - some.startDays).toBe(5);
    expect(some.fell).toBe(0);
  });
});

describe("comparison wording", () => {
  it("says the sample is too small and shows the number", () => {
    const r = comparisonSentence({ resolved: 0, fell: 0, rate: null, total: 7 }, { startDays: 4000, fell: 300, rate: 0.075 });
    expect(r.tooSmall).toBe(true);
    expect(r.sentence).toContain("Too few warnings to judge: 0 of 7 warnings have a full 21-day result");
    expect(r.sentence).toContain(`at least ${MIN_SAMPLE}`);
    expect(r.sentence).toContain("7.5% of the time (300 of 4,000 start days)");
  });
  it("never claims more than the numbers once the sample is large enough", () => {
    const worse = comparisonSentence({ resolved: 40, fell: 2, rate: 0.05, total: 45 }, { startDays: 1000, fell: 100, rate: 0.1 });
    expect(worse.sentence).toContain("were not followed by such falls more often");
    const better = comparisonSentence({ resolved: 40, fell: 10, rate: 0.25, total: 45 }, { startDays: 1000, fell: 100, rate: 0.1 });
    expect(better.sentence).toContain("not a promise");
  });
});

describe("scorecard", () => {
  const input = () => {
    const s = new Map<string, Series | null>([
      ["B", { closes: series("2026-06-01", Array(150).fill(5)), receipt: { ...receipt, id: "rb" } }],
      ["A", { closes: series("2026-06-01", Array(186).fill(2)), receipt }],
      ["C", null],
    ]);
    return {
      date: "2026-12-04", generatedAt: "2026-12-04T00:40:00.000Z", nowMs: ms("2026-12-04") + 40 * 60_000, series: s, models: [],
      warnings: [
        { fingerprint: "1".repeat(64), mint: "A", symbol: "A", issuedAt: "2026-12-03T21:46:00Z" },
        { fingerprint: "2".repeat(64), mint: "C", symbol: null, issuedAt: "2026-12-03T21:46:00Z" },
      ],
    };
  };
  it("marks new warnings too early, keeps the counts, and excludes warning start days", () => {
    const sc = buildScorecard(input());
    expect(sc.comparison.warnings).toMatchObject({ total: 2, resolved: 0, tooEarly: 1, noData: 1, rate: null });
    expect(sc.comparison.tooSmall).toBe(true);
    expect(sc.comparison.ordinaryDays.tokens).toBe(2);
    expect(sc.comparison.ordinaryDays.fell).toBe(0);
    expect(sc.receipts.map((r) => r.mint)).toEqual(["A", "B"]);
    expect(JSON.stringify(sc)).not.toMatch(/"close"/); // no raw CoinGecko prices in the saved file
  });
  it("hashes deterministically whatever the key order", () => {
    const a = buildScorecard(input());
    const shuffled = JSON.parse(JSON.stringify(a), (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
    expect(canonicalJson(shuffled)).toBe(canonicalJson(a));
    expect(sha256Hex(canonicalJson(buildScorecard(input())))).toBe(sha256Hex(canonicalJson(a)));
    expect(canonicalJson({ b: 1, a: [{ d: undefined, c: 2 }] })).toBe('{"a":[{"c":2}],"b":1}');
  });
  it("memo format round-trips", () => {
    const h = "ab".repeat(32);
    expect(scorecardMemo("2026-12-04", h)).toBe(`avoid-sentinel-scorecard:v1:2026-12-04:${h}`);
    expect(parseScorecardMemo(`Program log: Memo (len 112): "avoid-sentinel-scorecard:v1:2026-12-04:${h}"`)).toEqual({ date: "2026-12-04", sha256: h });
  });
});

describe("once per date", () => {
  it("saves the first scorecard of a date, serves its exact bytes, and records it once", async () => {
    const dir = tmp();
    const archive = new ScorecardArchive(dir);
    const { chain, sent } = fakeChain();
    let builds = 0;
    const build = async () => { builds++; return buildScorecard({ date: "2026-12-04", generatedAt: `2026-12-04T00:4${builds}:00.000Z`, nowMs: ms("2026-12-04"), warnings: [], series: new Map(), models: [] }); };
    const first = await dailyScorecard({ archive, date: "2026-12-04", build, chain });
    expect(first.result.action).toBe("recorded");
    const again = await dailyScorecard({ archive, date: "2026-12-04", build, chain });
    expect(again.result.action).toBe("already_recorded");
    expect(builds).toBe(1);
    expect(sent).toEqual([`avoid-sentinel-scorecard:v1:2026-12-04:${first.sha256}`]);
    const text = archive.text("2026-12-04")!;
    expect(sha256Hex(text)).toBe(first.sha256);
    expect(text).toBe(canonicalJson(JSON.parse(text)));
    // A new process (a restart) reads the same records and sends nothing.
    const after = await dailyScorecard({ archive: new ScorecardArchive(dir), date: "2026-12-04", build, chain });
    expect(after.result.action).toBe("already_recorded");
    expect(sent.length).toBe(1);
  });
  it("after a failed send, looks the signature up on chain before sending again", async () => {
    const store = new MemoStore(join(tmp(), "r.json"));
    const failing = fakeChain({ failSend: true });
    const r1 = await recordOnce({ store, key: "2026-12-04", sha256: "h", memo: "m", chain: failing.chain });
    expect(r1.action).toBe("failed");
    expect(r1.error).not.toContain("SECRET");
    expect(store.get("2026-12-04")!.pending!.signature).toBe("sig1");
    // Restart: the earlier transaction did land.
    const landed = fakeChain({ status: "confirmed" });
    const r2 = await recordOnce({ store, key: "2026-12-04", sha256: "h", memo: "m", chain: landed.chain });
    expect(r2.action).toBe("confirmed_pending");
    expect(r2.record.signature).toBe("sig1");
    expect(landed.prepared()).toBe(0);
  });
  it("waits while the earlier send is unknown and resends only once it has expired", async () => {
    const store = new MemoStore(join(tmp(), "r.json"));
    await recordOnce({ store, key: "d", sha256: "h", memo: "m", chain: fakeChain({ failSend: true }).chain });
    const unknown = fakeChain({ status: "unknown" });
    expect((await recordOnce({ store, key: "d", sha256: "h", memo: "m", chain: unknown.chain })).action).toBe("waiting");
    expect(unknown.prepared()).toBe(0);
    const expired = fakeChain({ status: "expired" });
    expect((await recordOnce({ store, key: "d", sha256: "h", memo: "m", chain: expired.chain })).action).toBe("recorded");
    expect(expired.sent).toEqual(["m"]);
  });
  it("without a wallet, computes and saves but sends nothing", async () => {
    const r = await recordOnce({ store: new MemoStore(join(tmp(), "r.json")), key: "d", sha256: "h", memo: "m", chain: null });
    expect(r.action).toBe("computed");
    expect(r.record.note).toMatch(/No recording wallet/);
  });
});

describe("model pre-registration", () => {
  const raw = JSON.stringify({ rules: [{ key: "price_vs_sol_14d", threshold: -0.2 }], name: "drop-and-holders", version: 1 });
  it("hashes the canonical model file and builds the memo", () => {
    const m = prepareModel(raw);
    expect(m.text).toBe('{"name":"drop-and-holders","rules":[{"key":"price_vs_sol_14d","threshold":-0.2}],"version":1}');
    expect(m.sha256).toBe(sha256Hex(m.text));
    expect(modelMemo(m.name, m.sha256)).toBe(`avoid-sentinel-model:v1:drop-and-holders:${m.sha256}`);
    expect(parseModelMemo(modelMemo(m.name, m.sha256))).toEqual({ name: "drop-and-holders", sha256: m.sha256 });
  });
  it("refuses files without a usable name", () => {
    expect(() => prepareModel("[1]")).toThrow(/object/);
    expect(() => prepareModel('{"name":"Bad Name:1"}')).toThrow(/name/);
    expect(() => prepareModel("not json")).toThrow(/JSON/);
  });
  it("stores the file, records once, and lists it with its registration time", async () => {
    const dir = tmp();
    const { chain, sent } = fakeChain();
    const now = () => new Date("2026-12-05T12:00:00.000Z");
    const r = await registerModel({ raw, dataDir: dir, chain, now });
    expect(r.result.action).toBe("recorded");
    expect((await registerModel({ raw, dataDir: dir, chain, now })).result.action).toBe("already_recorded");
    expect(sent).toEqual([r.memo]);
    const reg = new ModelRegistry(dir);
    expect(reg.list()).toEqual([{ name: "drop-and-holders", sha256: r.sha256, memo: r.memo, registeredAt: "2026-12-05T12:00:00.000Z", signature: "sig1", explorerUrl: "https://explorer.solana.com/tx/sig1?cluster=devnet" }]);
    expect(sha256Hex(reg.text(r.sha256)!)).toBe(r.sha256);
    expect(readFileSync(join(dir, "models", `drop-and-holders-${r.sha256}.json`), "utf8")).toBe(prepareModel(raw).text);
  });
  it("lists a model that is not recorded yet without a registration time", async () => {
    const dir = tmp();
    await registerModel({ raw, dataDir: dir, chain: null });
    expect(new ModelRegistry(dir).list()[0]).toMatchObject({ registeredAt: null, signature: null });
  });
});
