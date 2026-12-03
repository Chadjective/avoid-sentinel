/**
 * What the price did after each warning: the token's price at the last hourly
 * close before the warning, against its latest price, in dollars and against SOL.
 * Computed on the server from the stored warning and CoinGecko's on-chain
 * candles; results are kept in memory for at most an hour (well inside the
 * 24-hour limit on stored CoinGecko data).
 */
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { Receipt } from "../../engine/src/receipts.js";
import type { IssuedWarning } from "./watchlist.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const OUTCOME_TTL_MS = 60 * 60_000;
const HOUR = 3600;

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

type Candle = number[]; // [seconds, open, high, low, close, volume]

/** Close of the last candle that had fully closed at or before `atSec`. */
export function closeBefore(list: Candle[], atSec: number, spanSec: number): PricePoint | null {
  let best: Candle | null = null;
  for (const c of list) if (c[0]! + spanSec <= atSec && (!best || c[0]! > best[0]!)) best = c;
  return best && best[4]! > 0 ? { time: new Date((best[0]! + spanSec) * 1000).toISOString(), usd: best[4]! } : null;
}

/** Close of the newest candle (the current hour's close so far). */
export function latestClose(list: Candle[], nowSec: number, spanSec: number): PricePoint | null {
  let best: Candle | null = null;
  for (const c of list) if (!best || c[0]! > best[0]!) best = c;
  return best && best[4]! > 0 ? { time: new Date(Math.min((best[0]! + spanSec) * 1000, nowSec * 1000)).toISOString(), usd: best[4]! } : null;
}

export function outcomeFrom(w: { fingerprint: string; mint: string; issuedAt: string }, token: Candle[], sol: Candle[], spanSec: number, nowSec: number, receipts: Receipt[]): Outcome {
  const at = Math.floor(Date.parse(w.issuedAt) / 1000);
  const tb = closeBefore(token, at, spanSec), sb = closeBefore(sol, at, spanSec);
  const tl = latestClose(token, nowSec, spanSec), sl = latestClose(sol, nowSec, spanSec);
  const base = { fingerprint: w.fingerprint, mint: w.mint, issuedAt: w.issuedAt, receipts };
  if (!tb || !sb || !tl || !sl) return { ...base, before: null, latest: null, change: null, vsSol: null, note: "No price candles around the warning time." };
  if (Date.parse(tl.time) <= Date.parse(tb.time)) return { ...base, before: { token: tb, sol: sb }, latest: null, change: null, vsSol: null, note: "No trades since the warning." };
  const change = tl.usd / tb.usd - 1;
  return { ...base, before: { token: tb, sol: sb }, latest: { token: tl, sol: sl }, change, vsSol: (tl.usd / tb.usd) / (sl.usd / sb.usd) - 1 };
}

export class Outcomes {
  private cache = new Map<string, { at: number; list: Candle[]; span: number; receipt: Receipt } | null>();
  private inflight: Promise<Outcome[]> | null = null;
  private last: { at: number; key: string; result: Outcome[] } | null = null;
  constructor(private readonly cg: CoinGecko, private readonly now: () => number = Date.now) {}

  private async candles(mint: string, oldestSec: number) {
    const span = this.now() / 1000 - oldestSec < 900 * HOUR ? HOUR : 24 * HOUR;
    const key = `${mint}:${span}`;
    const hit = this.cache.get(key);
    if (hit !== undefined && (hit === null || this.now() - hit.at < OUTCOME_TTL_MS)) return hit;
    let v: { at: number; list: Candle[]; span: number; receipt: Receipt } | null = null;
    try {
      const r = await this.cg.tokenOhlcv(mint, span === HOUR ? "hour" : "day", { limit: 1000 });
      v = { at: this.now(), list: (r.data as any)?.data?.attributes?.ohlcv_list ?? [], span, receipt: r.receipt };
    } catch { v = null; }
    this.cache.set(key, v);
    return v;
  }

  /** Outcomes for every warning, newest first. One CoinGecko call per token (and one for SOL) per hour at most. */
  async forWarnings(list: IssuedWarning[]): Promise<Outcome[]> {
    const key = list.map((w) => w.fingerprint).join(",");
    if (this.last && this.last.key === key && this.now() - this.last.at < OUTCOME_TTL_MS) return this.last.result;
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const nowSec = this.now() / 1000;
      const oldest = Math.min(...list.map((w) => Date.parse(w.warning.issuedAt) / 1000), nowSec);
      const out: Outcome[] = [];
      for (const w of list) {
        const at = Date.parse(w.warning.issuedAt) / 1000;
        const sol = await this.candles(SOL_MINT, Math.min(oldest, at));
        const tok = await this.candles(w.warning.mint, at);
        const meta = { fingerprint: w.fingerprint, mint: w.warning.mint, issuedAt: w.warning.issuedAt };
        if (!tok || !sol) { out.push({ ...meta, before: null, latest: null, change: null, vsSol: null, receipts: [], note: "Price candles not available from CoinGecko." }); continue; }
        // Use the same candle size for token and SOL.
        const solSame = sol.span === tok.span ? sol : await this.candles(SOL_MINT, at);
        if (!solSame || solSame.span !== tok.span) { out.push({ ...meta, before: null, latest: null, change: null, vsSol: null, receipts: [], note: "Price candles not available from CoinGecko." }); continue; }
        out.push(outcomeFrom(meta, tok.list, solSame.list, tok.span, nowSec, [tok.receipt, solSame.receipt]));
      }
      this.last = { at: this.now(), key, result: out };
      return out;
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }
}
