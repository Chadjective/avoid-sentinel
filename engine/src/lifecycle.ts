import { daysBetween } from "./dates.js";
import { firstDay, lastDay, type DailySeries } from "./series.js";

export interface Lifecycle {
  firstDay: string;
  peakDay: string;
  peakPrice: number;
  lastDay: string;
  lastPrice: number;
  /** Change from peak to the last price (-0.9 = down 90%). */
  fromPeak: number;
  /** First day after the peak with price at or below `collapseRatio` of the peak. */
  collapseDay: string | null;
  daysFirstToPeak: number;
  daysPeakToCollapse: number | null;
}

/**
 * Lifecycle of a token's price. "firstDay" is when CoinGecko's data starts,
 * a stand-in for launch, and is labelled that way wherever it is shown.
 */
export function lifecycle(series: DailySeries, collapseRatio = 0.1): Lifecycle | null {
  const first = firstDay(series);
  const last = lastDay(series);
  if (!first || !last) return null;
  let peakDay = first;
  let peakPrice = -Infinity;
  for (const [d, v] of series) if (v > peakPrice) [peakDay, peakPrice] = [d, v];
  let collapseDay: string | null = null;
  for (const [d, v] of series) {
    if (d > peakDay && v <= peakPrice * collapseRatio) {
      collapseDay = d;
      break;
    }
  }
  const lastPrice = series.get(last)!;
  return {
    firstDay: first,
    peakDay,
    peakPrice,
    lastDay: last,
    lastPrice,
    fromPeak: lastPrice / peakPrice - 1,
    collapseDay,
    daysFirstToPeak: daysBetween(first, peakDay),
    daysPeakToCollapse: collapseDay ? daysBetween(peakDay, collapseDay) : null,
  };
}
