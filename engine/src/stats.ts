export function median(values: number[]): number | null {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

export function quantile(values: number[], q: number): number | null {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo]! + (v[hi]! - v[lo]!) * (pos - lo);
}

/** Groups smaller than this are shown as individual cases, never as a typical figure. */
export const MIN_GROUP = 5;

export interface Summary {
  n: number;
  median: number | null;
  p25: number | null;
  p75: number | null;
  shareNegative: number | null;
  /** false when n < MIN_GROUP: show the cases, not the median. */
  enough: boolean;
}

export function summarize(values: number[]): Summary {
  const v = values.filter(Number.isFinite);
  return {
    n: v.length,
    median: median(v),
    p25: quantile(v, 0.25),
    p75: quantile(v, 0.75),
    shareNegative: v.length ? v.filter((x) => x < 0).length / v.length : null,
    enough: v.length >= MIN_GROUP,
  };
}
