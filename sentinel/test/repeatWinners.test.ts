import { describe, expect, it } from "vitest";
import { RepeatWinnersClient, RW_FAIL_CACHE_MS, summarize, type FetchFn } from "../src/repeatWinners.js";
import { makeReceipt, sha256 } from "../../engine/src/receipts.js";
import { renderBrief } from "../src/render.js";
import type { Brief } from "../src/brief.js";

const MINT = "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx";
const W1 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const W2 = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const W3 = "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";
const BASE = "https://rw.example";
const cgReceipt = makeReceipt({ source: "coingecko", endpoint: "onchain_wallet_trades", url: "https://pro-api.coingecko.com/api/v3/onchain/x", fetchedAt: "2026-12-03T10:00:00.000Z", bodySha256: sha256("trades") });
const net = (netUsd: number) => ({ buys: 1, sells: 1, boughtUsd: Math.max(netUsd, 0), soldUsd: Math.max(-netUsd, 0), netUsd });

/** Shaped like Repeat Winners' GET /api/token/<mint> (src/tokenCheck.ts in that repo). */
const ready = {
  mint: MINT, symbol: "TEST", name: null, launchAt: null, checkedAt: "2026-12-03T10:00:05.000Z", listAsOf: "2026-12-03T00:00:00.000Z",
  repeatWinnersInList: 412,
  matched: [
    { address: W1, rank: 3, why: ["holds_now", "traded_last_24h"], labels: [], insiderStatements: ["Flagged automatically by rule: ..."], topTrader: null, holdingUsd: 1500, holdingReceiptIds: [], entry: null, net24h: net(-1200), net7d: net(-5000.4), net7dPartial: false, netReceiptIds: [cgReceipt.id], checked: true },
    { address: W2, rank: 10, why: ["top_trader"], labels: [], insiderStatements: [], topTrader: null, holdingUsd: null, holdingReceiptIds: [], entry: null, net24h: net(0), net7d: net(-2500), net7dPartial: true, netReceiptIds: [cgReceipt.id], checked: true },
    { address: W3, rank: 20, why: ["holds_now"], labels: [], insiderStatements: [], topTrader: null, holdingUsd: 900, holdingReceiptIds: [], entry: null, net24h: net(300), net7d: net(800), net7dPartial: false, netReceiptIds: [], checked: true },
    { address: "not-an-address", rank: 1, why: [], insiderStatements: [], net7d: net(-1e9) },
  ],
  summary: {}, calls: 3, durationMs: 1000, links: {}, receipts: { [cgReceipt.id]: cgReceipt, bogus: { id: "bogus", url: "javascript:alert(1)" } },
};
const okFetch = (body: unknown, status = 200): FetchFn & { calls: number } => {
  const f = (async () => { f.calls++; return { status, text: async () => JSON.stringify(body) }; }) as unknown as FetchFn & { calls: number };
  f.calls = 0;
  return f;
};

describe("Repeat Winners feed", () => {
  const receipt = makeReceipt({ source: "repeat_winners", endpoint: "repeat_winners_token", url: `${BASE}/api/token/${MINT}`, fetchedAt: "2026-12-03T10:00:06.000Z", bodySha256: sha256(JSON.stringify(ready)) });

  it("counts holders, net sellers and possible insiders selling, with receipts and links", () => {
    const r = summarize(ready, receipt, BASE, MINT);
    if (!r.available) throw new Error("expected available");
    expect(r.url).toBe(`${BASE}/#/?mint=${MINT}`);
    expect(r.listSize).toBe(412);
    expect(r.matched).toBe(3); // the malformed address is dropped
    expect(r.holding).toBe(2);
    expect(r.checked).toBe(3);
    expect(r.sellers7d).toEqual({ wallets: 2, netSoldUsd: 7500.4 });
    expect(r.sellers24h).toEqual({ wallets: 1, netSoldUsd: 1200 });
    expect(r.buyers7d).toBe(1);
    expect(r.possibleInsiders).toBe(1);
    expect(r.insidersSelling7d).toEqual({ wallets: 1, netSoldUsd: 5000.4 });
    expect(r.wallets[0]!.url).toBe(`${BASE}/#/wallet/${W1}`);
    expect(r.watch.map((w) => w.rule)).toEqual(["repeat_winners_selling", "possible_insiders_selling"]);
    const selling = r.watch[0]!;
    expect(selling.label).toBe("Repeat winners selling");
    expect(selling.text).toBe("2 of 3 repeat-winner wallets Repeat Winners checked sold more of this token than they bought in the last 7 days, net $7,500 sold; 1 in the last 24 hours, net $1,200 sold. For some wallets only the newest 300 trades were read.");
    expect(selling.link).toBe(r.url);
    // The Repeat Winners response and the CoinGecko response behind the net figures; never the malformed one.
    expect(selling.receipts.map((x) => x.id).sort()).toEqual([receipt.id, cgReceipt.id].sort());
    expect(r.receipts.some((x) => x.id === "bogus")).toBe(false);
    expect(r.watch[1]!.text).toMatch(/^1 wallet with Repeat Winners' "possible insider" marker sold more of this token than it bought in the last 7 days, net \$5,000 sold\. The marker is an automatic rule/);
  });

  it("has no watch items when nobody sold more than dust", () => {
    const dust = { ...ready.matched[0], net24h: net(-0.12), net7d: net(-9.99) };
    const calm = { ...ready, matched: [ready.matched[2], dust] };
    const r = summarize(calm, receipt, BASE, MINT);
    if (!r.available) throw new Error("expected available");
    expect(r.watch.length).toBe(0);
    expect(r.sellers7d.wallets).toBe(0);
    expect(r.possibleInsiders).toBe(1);
  });

  it("is not available while Repeat Winners builds its first list", async () => {
    const rw = new RepeatWinnersClient({ baseUrl: BASE, fetchImpl: okFetch({ firstUpdateRunning: true, status: {} }) });
    const r = await rw.forToken(MINT);
    expect(r.available).toBe(false);
    expect(r.url).toBe(`${BASE}/#/?mint=${MINT}`);
  });

  it("fetches once, then serves from its cache, with a receipt of the exact response", async () => {
    const f = okFetch(ready);
    const rw = new RepeatWinnersClient({ baseUrl: `${BASE}/`, fetchImpl: f, now: () => Date.parse("2026-12-03T10:00:06Z") });
    const a = await rw.forToken(MINT), b = await rw.forToken(MINT);
    expect(f.calls).toBe(1);
    expect(a).toBe(b);
    if (!a.available) throw new Error("expected available");
    expect(a.receipt.source).toBe("repeat_winners");
    expect(a.receipt.url).toBe(`${BASE}/api/token/${MINT}`);
    expect(a.receipt.bodySha256).toBe(sha256(JSON.stringify(ready)));
  });

  it("gives up quickly when the service hangs, and does not ask again for a while", async () => {
    let calls = 0;
    const hang: FetchFn = (_u, init) => { calls++; return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))); };
    let t = 0;
    const rw = new RepeatWinnersClient({ baseUrl: BASE, fetchImpl: hang, timeoutMs: 30, now: () => t });
    const started = Date.now();
    const r = await rw.forToken(MINT);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.available).toBe(false);
    if (!r.available) expect(r.reason).toMatch(/did not answer/);
    await rw.forToken(MINT);
    expect(calls).toBe(1);
    t += RW_FAIL_CACHE_MS + 1;
    await rw.forToken(MINT);
    expect(calls).toBe(2);
  });

  it("degrades on errors and bad answers instead of throwing", async () => {
    const down: FetchFn = async () => { throw new Error("ECONNREFUSED"); };
    expect((await new RepeatWinnersClient({ baseUrl: BASE, fetchImpl: down }).forToken(MINT)).available).toBe(false);
    expect((await new RepeatWinnersClient({ baseUrl: BASE, fetchImpl: okFetch({ error: "x" }, 503) }).forToken(MINT)).available).toBe(false);
    const garbled: FetchFn = async () => ({ status: 200, text: async () => "<html>" });
    expect((await new RepeatWinnersClient({ baseUrl: BASE, fetchImpl: garbled }).forToken(MINT)).available).toBe(false);
  });

  it("shows in the text brief (and so the MCP answer) as a watch item with receipts, or as not available", () => {
    const rw = summarize(ready, receipt, BASE, MINT);
    const base: Brief = { token: { mint: MINT, name: "Test", symbol: "TEST", coingeckoId: null }, asOf: "2026-12-03T10:00:06.000Z", facts: [], risks: [], signals: [], avoid: null, decision: "brief", reasonItems: [], reasons: [], traders: null, mainPool: null, changes: null, repeatWinners: rw, priceSource: null, receipts: rw.available ? rw.receipts : [] };
    const text = renderBrief(base);
    expect(text).toMatch(/~ Watch, not measured by the study: Repeat winners selling: 2 of 3 /);
    expect(text).toMatch(/Possible insiders selling/);
    expect(text).toContain(`${BASE}/#/?mint=${MINT}`);
    expect(text).not.toMatch(/\[\?\]/); // every figure's receipt is listed
    expect(renderBrief({ ...base, repeatWinners: { available: false, url: `${BASE}/#/?mint=${MINT}`, reason: "x" }, receipts: [] })).toMatch(/Repeat Winners not available/);
  });
});
