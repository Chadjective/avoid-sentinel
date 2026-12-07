/** Plain-text brief: one line per figure, each with its receipt number. */
import type { Brief } from "./brief.js";
import { decimalsToSeparate, pct } from "./wording.js";

export const REPEAT_WINNERS = "https://repeat-winners-production.up.railway.app/#/wallet/";
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const money = (v: number | null) => (v === null ? "—" : `$${Math.round(v).toLocaleString("en-US")}`);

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
      const d = s.threshold && s.value !== null ? decimalsToSeparate(s.value, s.threshold.threshold) : 1;
      const t = s.threshold ? `study threshold ${s.threshold.direction} ${pct(s.threshold.threshold, d)}; caught ${Math.round(s.threshold.hitRate * 100)}% of past collapses, fired on ${Math.round(s.threshold.falseAlarmRate * 100)}% of tokens that never collapsed` : "no threshold, information only";
      L.push(`  ${s.fired ? "!" : " "} ${s.label}: ${s.value === null ? "n/a" : pct(s.value, d)}${s.window ? ` (${s.window.from} to ${s.window.to})` : ""} (${s.note ?? t}) ${s.receipts.map((r) => tag(r.id)).join("")}`);
    }
  }
  if (b.model) {
    const m = b.model;
    L.push("", "Model risk estimate (display only; it does not trigger warnings):");
    L.push(m.percent !== null ? `  ${m.percent}% chance of collapse 7 to 21 days from now${m.status === "warn" ? ` (above the model's ${m.cutoffPercent}% line)` : ""}` : `  ${m.status}`);
    L.push(`  ${m.note}`);
    if (m.percent !== null) L.push(`  Inputs on the ${m.day} close: price vs SOL 14d ${pct(m.inputs.price_vs_sol_14d ?? 0, 1)}, below peak ${pct(m.inputs.from_peak_so_far ?? 0, 1)}, age ${m.inputs.age_days} days.`);
    L.push(`  Model: ${m.name} v${m.version} by Daniel, sha256 ${m.sha256.slice(0, 16)}..., registered on Solana ${m.registeredAt ?? "(pending)"}${m.explorerUrl ? ` ${m.explorerUrl}` : ""}`);
  }
  if (b.changes) {
    L.push("", `Since Sentinel last looked (${b.changes.since}), for information:`);
    for (const c of b.changes.changes) L.push(`  ${c.text} ${c.receipts.map((r) => tag(r.id)).join("")}`);
    if (b.changes.note) L.push(`  ${b.changes.note}`);
    if (b.changes.watch.length) {
      L.push("", "Watch (not measured by the study; these never trigger a warning on their own):");
      for (const w of b.changes.watch) L.push(`  ~ ${w.label}: ${w.text}. Sentinel's cut-off: ${w.cutoff}. ${w.receipts.map((r) => tag(r.id)).join("")}`);
    }
  } else L.push("", "Change since the last check: none yet (Sentinel has not looked at this token in the past 1 to 24 hours).");
  const rw = b.repeatWinners;
  if (rw && rw.available) {
    L.push("", `Repeat Winners (wallets that won on several meme tokens; not measured by the study, never triggers a warning on its own): ${rw.url}`);
    L.push(`  ${rw.matched} of ${rw.listSize ?? "?"} repeat-winner wallets hold or recently traded this token; ${rw.holding} hold it now; ${rw.checked} had their last 7 days of trades read; ${rw.possibleInsiders} carry a "possible insider" marker. ${tag(rw.receipt.id)}`);
    for (const w of rw.watch) L.push(`  ~ Watch, not measured by the study: ${w.label}: ${w.text} Cut-off: ${w.cutoff}. ${w.receipts.map((r) => tag(r.id)).join("")}`);
    for (const w of rw.wallets) {
      const net = (v: number | null) => (v === null ? "not read" : Math.abs(v) < 0.01 ? "even" : `${v < 0 ? "sold" : "bought"} ${money(Math.abs(v))} net`);
      L.push(`  ${short(w.address)}${w.rank !== null ? ` #${w.rank}` : ""}${w.holdsNow ? `  holds ${money(w.holdingUsd)}` : ""}  7 days: ${net(w.net7dUsd)}${w.net7dPartial ? " (newest 300 trades)" : ""}  24 hours: ${net(w.net24hUsd)}${w.possibleInsider ? "  possible-insider marker" : ""} ${w.receipts.map((r) => tag(r.id)).join("")}  ${w.url}`);
    }
  } else if (rw) L.push("", `Repeat Winners not available${rw.reason ? ` (${rw.reason})` : ""}. ${rw.url}`);
  if (b.traders) {
    const row = (t: (typeof b.traders.sellers)[number]) => `  ${short(t.address)}  ${t.label ?? t.name ?? "no label"}${t.type ? ` (${t.type})` : ""}  sold ${money(t.soldUsd)}, bought ${money(t.boughtUsd)}, realized ${money(t.realizedPnlUsd)} ${tag(t.receipt.id)}  ${REPEAT_WINNERS}${t.address}`;
    L.push("", "Largest sellers (total sold in USD, as CoinGecko reports for this token):");
    if (b.traders.sellers.length) b.traders.sellers.forEach((t) => L.push(row(t))); else L.push("  not available");
    L.push("", "Largest buyers (total bought in USD):");
    if (b.traders.buyers.length) b.traders.buyers.forEach((t) => L.push(row(t))); else L.push("  not available");
  } else L.push("", "Large traders: not available from CoinGecko for this token.");
  if (b.avoid) {
    L.push("", `AVOID.NET: ${b.avoid.url}  trust score ${b.avoid.trustScore ?? "n/a"} ${tag(b.avoid.receipt.id)}`);
    for (const e of b.avoid.recentEvents) L.push(`  ${e.date}: ${e.event}${e.source_url ? `  (${e.source_url})` : ""}`);
  } else L.push("", "AVOID.NET: no page for this token.");
  L.push("", "Receipts:");
  b.receipts.forEach((r, i) => L.push(`  [${i + 1}] ${r.url}  fetched ${r.fetchedAt}  sha256 ${r.bodySha256.slice(0, 16)}…`));
  L.push("", "Data provided by CoinGecko (https://www.coingecko.com/en/api). Not financial advice: these are measured signs, not predictions.");
  return L.join("\n");
}
