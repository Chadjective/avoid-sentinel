/**
 * What the price did after each warning: the token's price at the last hourly
 * close before the warning against its latest price, in dollars and against SOL.
 * Computed on the server from the stored warning and CoinGecko data (the token's
 * on-chain hourly candles; SOL's listed-coin hourly prices). Results are kept in
 * memory for at most an hour, well inside the 24-hour limit on stored CoinGecko data.
 */
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { Receipt } from "../../engine/src/receipts.js";
import type { IssuedWarning } from "./watchlist.js";

export const OUTCOME_TTL_MS = 60 * 60_000;
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/** A price at a moment, as [ms, usd]. For candles the moment is the candle's close. */
export type Point = [number, number];
export interface PricePoint { time: string; usd: number }
export interface Outcome {
  fingerprint: string;
  mint: string;
  issuedAt: string;
  before: { token: PricePoint; sol: PricePoint } | null;
  latest: { token: PricePoint; sol: PricePoint } | null;
  /** Token's own price change since the warning (0.1 = +10%). */
  change: number | null;
  /** Token's change relative to SOL: (token now / then) / (SOL now / then) - 1. */
  vsSol: number | null;
  receipts: Receipt[];
  note?: string;
}

/** On-chain candles ([seconds, o, h, l, c, v]) as close-time points, the open candle capped at `nowMs`. */
export function candlePoints(list: number[][], spanMs: number, nowMs: number): Point[] {
  return list.filter((c) => c[4]! > 0).map((c): Point => [Math.min(c[0]! * 1000 + spanMs, nowMs), c[4]!]).sort((a, b) => a[0] - b[0]);
}

/** The last point at or before `atMs`: never a price from after the moment. */
export function pointBefore(points: Point[], atMs: number): PricePoint | null {
  let best: Point | null = null;
  for (const p of points) if (p[0] <= atMs && p[1] > 0 && (!best || p[0] > best[0])) best = p;
  return best ? { time: new Date(best[0]).toISOString(), usd: best[1] } : null;
}

export function latestPoint(points: Point[]): PricePoint | null {
  let best: Point | null = null;
  for (const p of points) if (p[1] > 0 && (!best || p[0] > best[0])) best = p;
  return best ? { time: new Date(best[0]).toISOString(), usd: best[1] } : null;
}

export function outcomeFrom(w: { fingerprint: string; mint: string; issuedAt: string }, token: Point[], sol: Point[], receipts: Receipt[]): Outcome {
  const at = Date.parse(w.issuedAt);
  const tb = pointBefore(token, at), sb = pointBefore(sol, at);
  const tl = latestPoint(token), sl = latestPoint(sol);
  const base = { fingerprint: w.fingerprint, mint: w.mint, issuedAt: w.issuedAt, receipts };
  if (!tb || !sb || !tl || !sl) return { ...base, before: null, latest: null, change: null, vsSol: null, note: "No prices around the warning time." };
  if (Date.parse(tl.time) <= at) return { ...base, before: { token: tb, sol: sb }, latest: null, change: null, vsSol: null, note: "No trades since the warning." };
  const change = tl.usd / tb.usd - 1;
  return { ...base, before: { token: tb, sol: sb }, latest: { token: tl, sol: sl }, change, vsSol: tl.usd / tb.usd / (sl.usd / sb.usd) - 1 };
}

type Loaded = { at: number; points: Point[]; receipt: Receipt } | null;

export class Outcomes {
  private cache = new Map<string, Loaded>();
  private inflight: Promise<Outcome[]> | null = null;
  private last: { at: number; key: string; result: Outcome[] } | null = null;
  constructor(private readonly cg: CoinGecko, private readonly now: () => number = Date.now) {}

  private async load(key: string, fetcher: () => Promise<Loaded>): Promise<Loaded> {
    const hit = this.cache.get(key);
    if (hit !== undefined && (hit === null || this.now() - hit.at < OUTCOME_TTL_MS)) return hit;
    const v = await fetcher().catch(() => null);
    this.cache.set(key, v);
    return v;
  }

  /** Hourly candles for warnings under ~37 days old, daily beyond that. */
  private token(mint: string, issuedMs: number) {
    const hourly = this.now() - issuedMs < 900 * HOUR_MS;
    return this.load(`${mint}:${hourly ? "h" : "d"}`, async () => {
      const r = await this.cg.tokenOhlcv(mint, hourly ? "hour" : "day", { limit: 1000 });
      return { at: this.now(), points: candlePoints((r.data as any)?.data?.attributes?.ohlcv_list ?? [], hourly ? HOUR_MS : DAY_MS, this.now()), receipt: r.receipt };
    });
  }

  /** SOL's listed-coin prices: hourly points for up to 90 days, daily beyond. */
  private sol(oldestMs: number) {
    const hourly = this.now() - oldestMs < 89 * DAY_MS;
    return this.load(`sol:${hourly ? "h" : "d"}`, async () => {
      const r = hourly ? await this.cg.coinMarketChart("solana", 90, null) : await this.cg.coinMarketChart("solana", "max");
      return { at: this.now(), points: ((r.data as any)?.prices ?? []) as Point[], receipt: r.receipt };
    });
  }

  /** Outcomes for the given warnings. At most one CoinGecko call per token, plus one for SOL, per hour. */
  async forWarnings(list: IssuedWarning[]): Promise<Outcome[]> {
    const key = list.map((w) => w.fingerprint).join(",");
    if (this.last && this.last.key === key && this.now() - this.last.at < OUTCOME_TTL_MS) return this.last.result;
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const oldest = Math.min(...list.map((w) => Date.parse(w.warning.issuedAt)), this.now());
      const sol = await this.sol(oldest);
      const out: Outcome[] = [];
      for (const w of list) {
        const meta = { fingerprint: w.fingerprint, mint: w.warning.mint, issuedAt: w.warning.issuedAt };
        const tok = await this.token(w.warning.mint, Date.parse(w.warning.issuedAt));
        if (!tok || !sol) { out.push({ ...meta, before: null, latest: null, change: null, vsSol: null, receipts: [], note: "Prices not available from CoinGecko." }); continue; }
        out.push(outcomeFrom(meta, tok.points, sol.points, [tok.receipt, sol.receipt]));
      }
      this.last = { at: this.now(), key, result: out };
      return out;
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }
}
