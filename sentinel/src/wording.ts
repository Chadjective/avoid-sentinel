/**
 * Plain wording for warning reasons: what changed, by how much, and since when,
 * next to the study's threshold. Figures are shown with enough decimals that the
 * value and the threshold never print as the same number.
 */
import { createHash } from "node:crypto";
import type { SignalResult } from "./signals.js";

const MINUS = "−";

/** Decimals needed (1 to 4) so that `a` and `b`, as percentages, print differently. */
export function decimalsToSeparate(a: number, b: number, min = 1, max = 4): number {
  for (let d = min; d < max; d++) if ((a * 100).toFixed(d) !== (b * 100).toFixed(d)) return d;
  return max;
}

/** A fraction as a percentage with a real minus sign: -0.0123 -> "−1.2%". */
export function pct(v: number, decimals = 1, signed = true): string {
  const s = Math.abs(v * 100).toFixed(decimals);
  const zero = Number(s) === 0;
  return `${signed && !zero ? (v < 0 ? MINUS : "+") : ""}${s}%`;
}

const count = (n: number) => Math.round(n).toLocaleString("en-US");

/** One reason line for a fired measured sign. */
export function signalReason(s: SignalResult): string {
  const v = s.value ?? 0;
  const t = s.threshold?.threshold ?? null;
  const d = t === null ? 1 : decimalsToSeparate(v, t);
  const study = t === null ? "" : ` (study threshold ${pct(t, d)})`;
  const w = s.window;
  const moved = v < 0 ? "fell" : "rose";
  switch (s.key) {
    case "holders_14d":
      return `Holder count ${moved} ${pct(v, d, false)} over 14 days${w?.start !== undefined && w.end !== undefined ? `, from ${count(w.start)} on ${w.from} to ${count(w.end)} on ${w.to}` : ""}${study}`;
    case "price_vs_sol_14d": {
      const parts = w && w.tokenChange != null && w.solChange != null ? [`the token ${pct(w.tokenChange)}, SOL ${pct(w.solChange)}`] : [];
      if (t !== null) parts.push(`study threshold ${pct(t, d)}`);
      return `Price ${moved} ${pct(v, d, false)} against SOL over 14 days${w ? ` since ${w.from}` : ""}${parts.length ? ` (${parts.join("; ")})` : ""}`;
    }
    case "from_peak_so_far":
      return `Price is ${pct(v, d, false)} below its highest daily price${w ? `, reached on ${w.from}` : ""}${study}`;
    case "volume_trend_7d":
      return `Trading volume ${moved} ${pct(v, d, false)}, last 7 days against the 7 before${study}`;
    default:
      return `${s.label}: ${pct(v, d)}${study}`;
  }
}

/** A stable rule key for an AVOID.NET event, so each event warns once. */
export function avoidEventKey(date: string, event: string): string {
  return `avoid_event:${date}:${createHash("sha256").update(event).digest("hex").slice(0, 10)}`;
}

export function avoidEventReason(date: string, event: string): string {
  return `New on AVOID.NET (${date}): ${event}`;
}
