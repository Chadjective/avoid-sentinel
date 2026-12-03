import { addDays, dayOf } from "./dates.js";

/** One value per UTC day, keyed YYYY-MM-DD, kept in date order. */
export type DailySeries = Map<string, number>;

function sorted(entries: [string, number][]): DailySeries {
  return new Map(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** From CoinGecko `market_chart` `prices` ([ms, value][]); the last value of each day wins. */
export function fromMarketChart(points: [number, number][] | undefined): DailySeries {
  const m = new Map<string, number>();
  for (const [ms, v] of points ?? []) if (Number.isFinite(v) && v > 0) m.set(dayOf(ms), v);
  return sorted([...m]);
}

/** From on-chain OHLCV lists ([seconds, open, high, low, close, volume][]): the close of each day. */
export function fromOhlcv(list: number[][] | undefined): DailySeries {
  const m = new Map<string, number>();
  for (const row of list ?? []) {
    const [s, , , , close] = row;
    if (s !== undefined && close !== undefined && close > 0) m.set(dayOf(s * 1000), close);
  }
  return sorted([...m]);
}

/** From the holders chart (["2025-01-01T00:00:00.000Z", count][]). */
export function fromHoldersChart(list: [string, number][] | undefined): DailySeries {
  const m = new Map<string, number>();
  for (const [iso, count] of list ?? []) if (Number.isFinite(count)) m.set(iso.slice(0, 10), count);
  return sorted([...m]);
}

export interface Point {
  day: string;
  value: number;
}

/** The value on `day`, or the nearest earlier day within `maxGapDays`. */
export function valueOnOrBefore(series: DailySeries, day: string, maxGapDays = 0): Point | undefined {
  for (let g = 0; g <= maxGapDays; g++) {
    const d = addDays(day, -g);
    const v = series.get(d);
    if (v !== undefined) return { day: d, value: v };
  }
  return undefined;
}

export function firstDay(series: DailySeries): string | undefined {
  return series.keys().next().value;
}

export function lastDay(series: DailySeries): string | undefined {
  let last: string | undefined;
  for (const k of series.keys()) last = k;
  return last;
}

/** Percentage change from `days` before `endDay` to `endDay` (0.1 = +10%). */
export function pctChange(series: DailySeries, endDay: string, days: number, maxGapDays = 1): number | null {
  const end = valueOnOrBefore(series, endDay, maxGapDays);
  const start = valueOnOrBefore(series, addDays(endDay, -days), maxGapDays);
  if (!end || !start || start.value === 0) return null;
  return end.value / start.value - 1;
}
