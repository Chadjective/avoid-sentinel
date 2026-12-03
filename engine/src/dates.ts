export type DatePrecision = "day" | "month" | "year" | "unknown";

export interface ParsedDate {
  precision: DatePrecision;
  /** YYYY-MM-DD for day precision; the first day of the period otherwise. */
  date?: string;
}

const DAY_MS = 86_400_000;

/** Parse an AVOID timeline date ("2025-01-19", "2025-01", "2025"). Only "day" may be placed on a chart. */
export function parseEventDate(raw: string | undefined | null): ParsedDate {
  const s = (raw ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m && isValidDay(s)) return { precision: "day", date: s };
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { precision: "month", date: `${s}-01` };
  m = s.match(/^(\d{4})$/);
  if (m) return { precision: "year", date: `${s}-01-01` };
  return { precision: "unknown" };
}

export function isValidDay(s: string): boolean {
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** UTC calendar day of a timestamp in milliseconds. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return dayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}
