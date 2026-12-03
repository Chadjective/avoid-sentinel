/** Plain-text brief: one line per figure, each with its receipt number. */
import type { Brief } from "./brief.js";
import { fmtSignal } from "./brief.js";

const num = (v: unknown, unit?: string) => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (unit === "USD") return n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${n.toPrecision(4)}`;
  if (unit === "%") return `${n.toFixed(1)}%`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
};

export function renderBrief(b: Brief): string {
  const ref = new Map(b.receipts.map((r, i) => [r.id, i + 1]));
  const tag = (id: string) => `[${ref.get(id) ?? "?"}]`;
  const head = { quiet: "Nothing to report", brief: "Brief", warning: "WARNING" }[b.decision];
  const L: string[] = [];
  L.push(`${head}: ${b.token.name ?? "Unknown token"} (${b.token.symbol ?? "?"})  ${b.token.mint}`);
  L.push(`As of ${b.asOf}`);
  if (b.reasons.length) { L.push("", "Why:"); for (const r of b.reasons) L.push(`  - ${r}`); }
  L.push("", "Facts:");
  for (const f of b.facts) L.push(`  ${f.label}: ${num(f.value, f.unit)} ${tag(f.receipt.id)}`);
  if (b.risks.length) { L.push("", "Risk flags:"); for (const r of b.risks) L.push(`  - ${r.text} ${tag(r.receipt.id)}`); }
  if (b.signals.length) {
    L.push("", `Warning signs (thresholds from Long Tail Ledger's study; price data: ${b.priceSource === "onchain_ohlcv" ? "on-chain daily candles" : "CoinGecko daily history"}):`);
    for (const s of b.signals) {
      const t = s.threshold ? `fires ${s.threshold.direction} ${fmtSignal(s.key, s.threshold.threshold)}; caught ${Math.round(s.threshold.hitRate * 100)}% of past collapses, ${Math.round(s.threshold.falseAlarmRate * 100)}% false alarms` : "no threshold, information only";
      L.push(`  ${s.fired ? "!" : " "} ${s.label}: ${fmtSignal(s.key, s.value)} (${s.note ?? t}) ${s.receipts.map((r) => tag(r.id)).join("")}`);
    }
  }
  if (b.avoid) {
    L.push("", `AVOID.NET: ${b.avoid.url}  trust score ${b.avoid.trustScore ?? "n/a"} ${tag(b.avoid.receipt.id)}`);
    for (const e of b.avoid.recentEvents) L.push(`  ${e.date}: ${e.event}${e.source_url ? `  (${e.source_url})` : ""}`);
  } else L.push("", "AVOID.NET: no page for this token.");
  L.push("", "Receipts:");
  b.receipts.forEach((r, i) => L.push(`  [${i + 1}] ${r.url}  fetched ${r.fetchedAt}  sha256 ${r.bodySha256.slice(0, 16)}…`));
  L.push("", "Data provided by CoinGecko (https://www.coingecko.com/en/api). Not financial advice: these are measured signs, not predictions.");
  return L.join("\n");
}
