import { addDays } from "./dates.js";
import { valueOnOrBefore, type DailySeries } from "./series.js";

export interface WindowResult {
  days: number;
  /** The token's own change over the window (0.1 = +10%). */
  token: number | null;
  /** The benchmark's (SOL's) change over the same days. */
  benchmark: number | null;
  /** token - benchmark: the part of the move that belongs to the token. */
  abnormal: number | null;
  /** The days actually used, which may be up to `maxGapDays` earlier than asked. */
  from?: string;
  to?: string;
}

/**
 * Change from day t to day t+n, for token and benchmark.
 * abnormal_n = P(t+n)/P(t) - S(t+n)/S(t)
 * Both series must have a value within `maxGapDays` of each end, or the window is null.
 */
export function windowReturn(token: DailySeries, benchmark: DailySeries, start: string, days: number, maxGapDays = 1): WindowResult {
  const end = addDays(start, days);
  const t0 = valueOnOrBefore(token, start, maxGapDays);
  const t1 = valueOnOrBefore(token, end, maxGapDays);
  const b0 = valueOnOrBefore(benchmark, start, maxGapDays);
  const b1 = valueOnOrBefore(benchmark, end, maxGapDays);
  if (!t0 || !t1 || t1.day <= t0.day) return { days, token: null, benchmark: null, abnormal: null };
  const tr = t1.value / t0.value - 1;
  const br = b0 && b1 && b1.day > b0.day ? b1.value / b0.value - 1 : null;
  return { days, token: tr, benchmark: br, abnormal: br === null ? null : tr - br, from: t0.day, to: t1.day };
}

export interface EventResult {
  day: string;
  after: WindowResult[];
  /** The 7 days before the event, to spot news that leaked early. */
  before7: WindowResult;
}

export const DEFAULT_WINDOWS = [1, 7, 30] as const;

export function studyEvent(token: DailySeries, benchmark: DailySeries, day: string, windows: readonly number[] = DEFAULT_WINDOWS): EventResult {
  return {
    day,
    after: windows.map((n) => windowReturn(token, benchmark, day, n)),
    before7: windowReturn(token, benchmark, addDays(day, -7), 7),
  };
}
