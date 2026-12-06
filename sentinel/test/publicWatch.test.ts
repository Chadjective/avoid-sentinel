import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Watchlist } from "../src/watchlist.js";
import { describeAdd, PublicWatch, type Validate } from "../src/publicWatch.js";

const M = (i: number) => `Mint${String(i).padStart(4, "0")}11111111111111111111111111111`.slice(0, 44);
const ok: Validate = async () => ({ ok: true, symbol: "TEST" });
const setup = (limits = { perPersonPerDay: 3, perDay: 5, maxPublic: 6, days: 30 }) => {
  const dir = mkdtempSync(join(tmpdir(), "pw-"));
  const wl = new Watchlist(dir);
  return { dir, wl, pw: new PublicWatch(wl, dir, limits) };
};
const t0 = new Date("2026-12-06T10:00:00Z");

describe("public watchlist limits", () => {
  it("caps each person per day and counts renewals", async () => {
    const { pw } = setup();
    const r = await pw.add([M(1), M(2), M(3), M(4)], "1.1.1.1", ok, t0);
    expect(r.added.map((a) => a.mint)).toEqual([M(1), M(2), M(3)]);
    expect(r.refused[0]!.reason).toMatch(/per person per day/);
    expect(r.remainingToday).toBe(0);
    const again = await pw.add([M(1)], "1.1.1.1", ok, t0);
    expect(again.refused).toHaveLength(1);
  });

  it("caps everyone together per day, and resets the next UTC day", async () => {
    const { pw } = setup();
    await pw.add([M(1), M(2), M(3)], "a", ok, t0);
    const b = await pw.add([M(4), M(5), M(6)], "b", ok, t0);
    expect(b.added).toHaveLength(2);
    expect(b.refused[0]!.reason).toMatch(/for everyone/);
    const next = await pw.add([M(6)], "b", ok, new Date("2026-12-07T00:01:00Z"));
    expect(next.added).toHaveLength(1);
  });

  it("never counts or expires the operator's tokens, and drops visitor tokens after their days", async () => {
    const { wl, pw } = setup();
    wl.add([M(9)]);
    const r = await pw.add([M(9), M(1)], "a", ok, t0);
    expect(r.alreadyWatched).toEqual([M(9)]);
    expect(r.added).toHaveLength(1);
    expect(wl.expirePublic(new Date("2027-01-04T10:00:00Z"))).toEqual([]);
    expect(wl.expirePublic(new Date("2027-01-05T10:00:01Z"))).toEqual([M(1)]);
    expect(wl.list().map((e) => e.mint)).toEqual([M(9)]);
  });

  it("re-adding a visitor token renews it instead of adding a duplicate", async () => {
    const { wl, pw } = setup();
    await pw.add([M(1)], "a", ok, t0);
    const r = await pw.add([M(1)], "b", ok, new Date("2026-12-20T10:00:00Z"));
    expect(r.renewed[0]!.until.slice(0, 10)).toBe("2027-01-19");
    expect(wl.list()).toHaveLength(1);
  });

  it("refuses tokens CoinGecko does not know, without using up the day's room", async () => {
    const { pw } = setup();
    const r = await pw.add([M(1)], "a", async () => ({ ok: false, reason: "CoinGecko has no on-chain data for that address" }), t0);
    expect(r.refused[0]!.reason).toMatch(/no on-chain data/);
    expect(pw.status(t0).today.added).toBe(0);
  });

  it("stops at the cap on visitor-added tokens", async () => {
    const { pw } = setup({ perPersonPerDay: 10, perDay: 10, maxPublic: 2, days: 30 });
    const r = await pw.add([M(1), M(2), M(3)], "a", ok, t0);
    expect(r.added).toHaveLength(2);
    expect(r.refused[0]!.reason).toMatch(/list is full/);
  });

  it("never stores the address itself", async () => {
    const { dir, pw } = setup();
    await pw.add([M(1)], "203.0.113.77", ok, t0);
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), "utf8")).not.toContain("203.0.113.77");
    expect(describeAdd(await pw.add([M(2)], "203.0.113.77", ok, t0))).toMatch(/You can add 1 more today/);
  });
});
