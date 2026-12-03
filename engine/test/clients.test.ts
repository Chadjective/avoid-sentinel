import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGecko } from "../src/coingecko.js";
import { AvoidClient } from "../src/avoid.js";
import { DiskCache, MAX_CACHE_AGE_MS } from "../src/cache.js";
import { getText, HttpError, RateLimiter, type FetchLike } from "../src/http.js";
import { resolvePath, sha256 } from "../src/receipts.js";
import { parseDotEnv } from "../src/config.js";

function fakeFetch(responses: { status: number; body: string; headers?: Record<string, string> }[]) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return { status: r.status, headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null }, text: async () => r.body };
  };
  return { impl, calls };
}
const noRetry = { retries: 0, baseDelayMs: 0 };
const fastRetry = { retries: 3, baseDelayMs: 0, sleep: async () => {} };

describe("CoinGecko client", () => {
  it("sends the key only in a header and never puts it in the receipt", async () => {
    const body = JSON.stringify({ data: { attributes: { holders: { count: 42 } } } });
    const { impl, calls } = fakeFetch([{ status: 200, body }]);
    const cg = new CoinGecko({ apiKey: "SECRET-KEY", fetchImpl: impl, retry: noRetry, now: () => Date.parse("2026-12-03T00:00:00Z") });
    const res = await cg.tokenInfo("Mint111");
    expect(calls[0]!.url).toBe("https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/Mint111/info");
    expect(calls[0]!.headers["x-cg-pro-api-key"]).toBe("SECRET-KEY");
    expect(JSON.stringify(res.receipt)).not.toContain("SECRET-KEY");
    expect(res.receipt.bodySha256).toBe(sha256(body));
    expect(res.receipt.endpoint).toBe("token_info");
    expect(resolvePath(res.data, ["data", "attributes", "holders", "count"])).toBe(42);
  });
  it("refuses to start without a key", () => {
    expect(() => new CoinGecko({ apiKey: "" })).toThrow(/COINGECKO_PRO_API_KEY/);
  });
  it("builds sorted query strings", async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: "{}" }]);
    await new CoinGecko({ apiKey: "k", fetchImpl: impl, retry: noRetry }).walletPnl("W1");
    expect(calls[0]!.url).toBe("https://pro-api.coingecko.com/api/v3/onchain/wallets/W1/pnl?networks=solana&per_page=300");
  });
});

describe("cache", () => {
  it("serves a fresh copy with fromCache and makes no second request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "engine-cache-"));
    let t = Date.parse("2026-12-03T00:00:00Z");
    const cache = new DiskCache(dir, () => t);
    const { impl, calls } = fakeFetch([{ status: 200, body: '{"a":1}' }]);
    const cg = new CoinGecko({ apiKey: "k", cache, fetchImpl: impl, retry: noRetry, now: () => t });
    await cg.tokenInfo("M");
    const again = await cg.tokenInfo("M");
    expect(calls.length).toBe(1);
    expect(again.receipt.fromCache).toBe(true);
    t += 2 * 60 * 60 * 1000; // two hours: past the one-hour token info TTL
    await cg.tokenInfo("M");
    expect(calls.length).toBe(2);
  });
  it("never serves anything older than 24 hours, whatever the caller asks", () => {
    const dir = mkdtempSync(join(tmpdir(), "engine-cache-"));
    let t = Date.parse("2026-12-03T00:00:00Z");
    const cache = new DiskCache(dir, () => t);
    cache.set("k", { body: "{}", receipt: { id: "x", source: "coingecko", endpoint: "e", url: "u", fetchedAt: new Date(t).toISOString(), bodySha256: "h", fromCache: false } });
    t += MAX_CACHE_AGE_MS + 1;
    expect(cache.get("k", 7 * MAX_CACHE_AGE_MS)).toBeUndefined();
  });
});

describe("http", () => {
  it("retries 429 and 5xx, then succeeds", async () => {
    const { impl, calls } = fakeFetch([{ status: 429, body: "slow" }, { status: 503, body: "busy" }, { status: 200, body: "ok" }]);
    const r = await getText(impl, "u", {}, "u", fastRetry);
    expect(r.text).toBe("ok");
    expect(calls.length).toBe(3);
  });
  it("does not retry a 400", async () => {
    const { impl, calls } = fakeFetch([{ status: 400, body: "bad" }, { status: 200, body: "ok" }]);
    await expect(getText(impl, "u", {}, "u", fastRetry)).rejects.toBeInstanceOf(HttpError);
    expect(calls.length).toBe(1);
  });
  it("limits requests per minute", async () => {
    let t = 0;
    const waits: number[] = [];
    const lim = new RateLimiter(2, () => t, async (ms) => { waits.push(ms); t += ms; });
    await lim.take(); await lim.take(); await lim.take();
    expect(waits.length).toBe(1);
    expect(t).toBeGreaterThanOrEqual(60_000);
  });
});

describe("AVOID client", () => {
  it("returns null when AVOID has no page for a token", async () => {
    const { impl } = fakeFetch([{ status: 200, body: JSON.stringify({ matches: [], total: 0 }) }]);
    expect(await new AvoidClient({ fetchImpl: impl, retry: noRetry }).pageForToken("M")).toBeNull();
  });
  it("follows a lookup to the page and its timeline", async () => {
    const { impl, calls } = fakeFetch([
      { status: 200, body: JSON.stringify({ matches: [{ slug: "wif" }], total: 1 }) },
      { status: 200, body: JSON.stringify({ investigation: { slug: "wif", timeline: [{ date: "2024-03-31", event: "x" }] } }) },
    ]);
    const page = await new AvoidClient({ fetchImpl: impl, retry: noRetry }).pageForToken("M");
    expect(calls.map((c) => c.url)).toEqual(["https://avoid.net/api/v1/lookup?address=M", "https://avoid.net/api/v1/investigations/wif"]);
    expect(page!.data.timeline![0]!.date).toBe("2024-03-31");
  });
});

describe("config", () => {
  it("parses .env lines with quotes, comments and export", () => {
    expect(parseDotEnv('# c\nexport A=1\nB="two"\nC=\'3\'\n')).toEqual({ A: "1", B: "two", C: "3" });
  });
});
