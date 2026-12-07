/**
 * One brief for one Solana token: current facts, measured warning signs, and
 * AVOID.NET's page, each figure with the receipt of the response it came from.
 */
import { CoinGecko } from "../../engine/src/coingecko.js";
import { AvoidClient } from "../../engine/src/avoid.js";
import { HttpError } from "../../engine/src/http.js";
import { resolvePath, type Fact, type Receipt, type Sourced } from "../../engine/src/receipts.js";
import { fromMarketChart, fromOhlcv, fromHoldersChart, type DailySeries } from "../../engine/src/series.js";
import { addDays, dayOf } from "../../engine/src/dates.js";
import { collapsedBy, evaluateSignals, type SignalResult, type Thresholds } from "./signals.js";
import { avoidEventKey, avoidEventReason, pct, signalReason } from "./wording.js";
import type { Changes, Snapshot } from "./compare.js";
import type { RepeatWinnersClient, RepeatWinnersOut } from "./repeatWinners.js";
import { scoreForBrief, type LoadedModel, type ModelResult } from "./warningModel.js";

export type Decision = "quiet" | "brief" | "warning";
export interface Brief {
  token: { mint: string; name: string | null; symbol: string | null; coingeckoId: string | null };
  asOf: string;
  facts: Fact[];
  risks: { key: string; text: string; receipt: Receipt }[];
  signals: (SignalResult & { receipts: Receipt[] })[];
  avoid: { slug: string; url: string; trustScore: number | null; recentEvents: { date: string; event: string; source_url?: string }[]; receipt: Receipt } | null;
  decision: Decision;
  /** Why this brief is a warning, one line per rule, with the rule key and figure behind it. */
  reasonItems: ReasonItem[];
  reasons: string[];
  /** The largest buyers and sellers CoinGecko reports for this token. */
  traders: { sellers: Trader[]; buyers: Trader[]; receipts: Receipt[] } | null;
  mainPool: { address: string; name: string | null; receipt: Receipt } | null;
  /** Change since Sentinel last looked at this token (filled in by attachChanges). */
  changes: Changes | null;
  /**
   * Repeat Winners' view of this token (null when not asked for). Its watch items
   * are not measured by the study and never trigger a warning on their own.
   */
  repeatWinners: RepeatWinnersOut | null;
  priceSource: "coingecko_market_chart" | "onchain_ohlcv" | null;
  /** Daniel's warning model, display only; null until its registration is confirmed on Solana. */
  model?: ModelResult | null;
  receipts: Receipt[];
}

export interface ReasonItem { rule: string; text: string; value: number | null; threshold: { threshold: number; direction: "below" | "above" } | null }
export interface Trader { address: string; label: string | null; type: string | null; name: string | null; soldUsd: number | null; boughtUsd: number | null; realizedPnlUsd: number | null; sells: number | null; buys: number | null; receipt: Receipt }

/** How many of the largest sellers and buyers a brief lists. */
export const TRADERS_SHOWN = 5;

/** AVOID.NET trust scores at or below this are shown as a risk flag. */
export const LOW_TRUST = 30;
const SOL_MINT = "So11111111111111111111111111111111111111112";

async function soft<T>(p: Promise<Sourced<T>>): Promise<Sourced<T> | null> {
  try { return await p; } catch (e) { if (e instanceof HttpError && (e.status === 400 || e.status === 404)) return null; throw e; }
}

/** The warning model and its Solana registration; the model is shown only once registered. */
export interface WarningModelSource { loaded: LoadedModel; registration: () => { registeredAt: string | null; explorerUrl: string | null } | null }

export async function buildBrief(cg: CoinGecko, avoid: AvoidClient, mint: string, opts: { thresholds: Thresholds | null; now?: () => number; avoidSiteUrl?: string; recentDays?: number; repeatWinners?: RepeatWinnersClient; warningModel?: WarningModelSource }): Promise<Brief> {
  const now = opts.now ?? Date.now;
  const today = dayOf(now());
  const receipts = new Map<string, Receipt>();
  const keep = <T>(s: Sourced<T> | null) => { if (s) receipts.set(s.receipt.id, s.receipt); return s; };
  const facts: Fact[] = [];
  // Asked first and awaited last: it runs alongside the CoinGecko calls and never throws.
  const rwPending = opts.repeatWinners?.forToken(mint) ?? null;
  const fact = (s: Sourced<any> | null, key: string, label: string, path: (string | number)[], unit?: string, num = false) => {
    if (!s) return;
    const raw = resolvePath(s.data, path);
    if (raw === undefined || raw === null) return;
    facts.push({ key, label, value: num ? Number(raw) : (raw as any), unit, receipt: s.receipt, path });
  };

  const info = keep(await soft(cg.tokenInfo(mint)));
  const a = ["data", "attributes"];
  const attr: any = info ? resolvePath(info.data, a) : null;
  const coingeckoId: string | null = attr?.coingecko_coin_id ?? null;
  fact(info, "holders", "Holders", [...a, "holders", "count"], undefined, true);
  fact(info, "top10_pct", "Share of supply held by the top 10 wallets", [...a, "holders", "distribution_percentage", "top_10"], "%", true);
  fact(info, "gt_score", "GeckoTerminal score (0-100)", [...a, "gt_score"], undefined, true);
  fact(info, "dev_holding_pct", "Developer wallet's share of supply", [...a, "developer_holding_percentage"], "%", true);

  const price = keep(await soft(cg.tokenPrice([mint])));
  fact(price, "price_usd", "Price", ["data", "attributes", "token_prices", mint], "USD", true);
  fact(price, "change_24h_pct", "Price change, 24 hours", ["data", "attributes", "h24_price_change_percentage", mint], "%", true);

  const pools = keep(await soft(cg.tokenPools(mint)));
  fact(pools, "top_pool_liquidity", "Liquidity in the largest pool", ["data", 0, "attributes", "reserve_in_usd"], "USD", true);
  const pool0: any = pools ? resolvePath(pools.data, ["data", 0, "attributes"]) : null;
  const mainPool: Brief["mainPool"] = pool0?.address ? { address: String(pool0.address), name: pool0.name ?? null, receipt: pools!.receipt } : null;

  // Largest sellers and buyers, two requests sorted by CoinGecko (total sold, total bought in USD).
  const toTrader = (x: any, receipt: Receipt): Trader => {
    const n = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    return { address: String(x.address), label: x.label || null, type: x.type || null, name: x.name || null, soldUsd: n(x.total_sell_usd), boughtUsd: n(x.total_buy_usd), realizedPnlUsd: n(x.realized_pnl_usd), sells: n(x.total_sell_count), buys: n(x.total_buy_count), receipt };
  };
  const tradersOf = (s: Sourced<any> | null) => (s ? ((resolvePath(s.data, ["data", "attributes", "traders"]) as any[] | undefined) ?? []).filter((x) => x?.address).slice(0, TRADERS_SHOWN).map((x) => toTrader(x, s.receipt)) : []);
  const sellersR = keep(await soft(cg.topTraders(mint, { traders: 10, sort: "total_sell_usd_desc" })));
  const buyersR = keep(await soft(cg.topTraders(mint, { traders: 10, sort: "total_buy_usd_desc" })));
  const traders: Brief["traders"] = sellersR || buyersR
    ? { sellers: tradersOf(sellersR).filter((t) => (t.soldUsd ?? 0) > 0), buyers: tradersOf(buyersR).filter((t) => (t.boughtUsd ?? 0) > 0), receipts: [sellersR?.receipt, buyersR?.receipt].filter((r): r is Receipt => !!r) }
    : null;

  // Fixed risk flags: not measured by the study, reported as plain facts.
  const risks: Brief["risks"] = [];
  if (info && attr) {
    if (attr.mint_authority && attr.mint_authority !== "no") risks.push({ key: "mint_authority", text: "The creator can still mint more tokens (mint authority is active).", receipt: info.receipt });
    if (attr.freeze_authority && attr.freeze_authority !== "no") risks.push({ key: "freeze_authority", text: "The creator can freeze wallets (freeze authority is active).", receipt: info.receipt });
    if (attr.is_honeypot === "yes" || attr.is_honeypot === true) risks.push({ key: "honeypot", text: "Flagged as a honeypot: buyers may be unable to sell.", receipt: info.receipt });
  }

  const hist = await fetchHistory(cg, mint, coingeckoId);
  for (const r of hist?.receipts ?? []) receipts.set(r.id, r);
  const series = hist ? { price: hist.price, volume: hist.volume } : null;
  const priceSource: Brief["priceSource"] = hist?.source ?? null;
  const historyReceipts: Receipt[] = hist?.receipts ?? [];
  const solSeries: DailySeries = hist?.sol ?? new Map();
  const reg = opts.warningModel?.registration() ?? null;
  const model: ModelResult | null = hist && opts.warningModel && reg?.registeredAt ? scoreForBrief(opts.warningModel.loaded, reg, hist, today) : null;
  const hc = keep(await soft(cg.holdersChart(mint, "30")));
  const holders = hc ? fromHoldersChart((hc.data as any).data?.attributes?.token_holders_list) : null;

  const signals = series
    ? evaluateSignals({ price: series.price, volume: series.volume, sol: solSeries, holders: holders?.size ? holders : null, today }, opts.thresholds).map((s) => ({ ...s, receipts: s.key === "holders_14d" ? (hc ? [hc.receipt] : []) : historyReceipts }))
    : [];

  // AVOID.NET page, if there is one.
  let avoidOut: Brief["avoid"] = null;
  const page = await avoid.pageForToken(mint).catch(() => null);
  if (page) {
    receipts.set(page.receipt.id, page.receipt);
    const inv: any = page.data;
    const since = addDays(today, -(opts.recentDays ?? 30));
    const recent = (inv.timeline ?? []).filter((e: any) => /^\d{4}-\d{2}-\d{2}$/.test(e.date ?? "") && e.date >= since);
    if (typeof inv.trust_score === "number" && inv.trust_score <= LOW_TRUST) risks.push({ key: "avoid_low_trust", text: `AVOID.NET's trust score for this token is ${inv.trust_score} out of 100.`, receipt: page.receipt });
    avoidOut = { slug: inv.slug, url: `${opts.avoidSiteUrl ?? "https://avoid.net"}/${inv.slug}`, trustScore: inv.trust_score ?? null, recentEvents: recent.map((e: any) => ({ date: e.date, event: e.event, source_url: e.source_url || undefined })), receipt: page.receipt };
  }

  const past = signals.find((s) => s.key === "from_peak_so_far" && s.note?.startsWith("Already"));
  const collapseDay = series ? collapsedBy(series.price, today) : null;
  const fromPeak = signals.find((s) => s.key === "from_peak_so_far");
  if (!past && collapseDay && fromPeak?.value != null) risks.push({ key: "collapsed", text: `Collapsed on ${collapseDay} (fell 90% below its highest daily price); now ${pct(fromPeak.value)} from that high. Measured warning signs no longer apply.`, receipt: fromPeak.receipts[0]! });
  if (past) risks.push({ key: "collapsed", text: `Already collapsed: ${pct(past.value!)} from its highest daily price${past.window ? ` (reached on ${past.window.from})` : ""}.`, receipt: past.receipts[0]! });
  const reasonItems: ReasonItem[] = [];
  for (const s of signals.filter((s) => s.fired)) reasonItems.push({ rule: s.key, text: signalReason(s), value: s.value, threshold: s.threshold ? { threshold: s.threshold.threshold, direction: s.threshold.direction } : null });
  for (const e of avoidOut?.recentEvents ?? []) reasonItems.push({ rule: avoidEventKey(e.date, e.event), text: avoidEventReason(e.date, e.event), value: null, threshold: null });
  const reasons = reasonItems.map((r) => r.text);
  const repeatWinners = rwPending ? await rwPending : null;
  if (repeatWinners?.available) for (const r of repeatWinners.receipts) receipts.set(r.id, r);
  // Repeat Winners watch items can make a quiet brief "risks noted"; they never make a warning.
  const decision: Decision = reasons.length ? "warning" : risks.length || (repeatWinners?.available && repeatWinners.watch.length) ? "brief" : "quiet";

  return {
    token: { mint, name: attr?.name ?? null, symbol: attr?.symbol ?? null, coingeckoId },
    asOf: new Date(now()).toISOString(), facts, risks, signals, avoid: avoidOut, decision, reasonItems, reasons, traders, mainPool, changes: null, repeatWinners, priceSource, model,
    receipts: [...receipts.values()],
  };
}

/** The key figures the next check compares against. */
export function snapshotOf(b: Brief): Snapshot {
  const figures: Snapshot["figures"] = {};
  for (const k of ["holders", "top10_pct", "top_pool_liquidity", "dev_holding_pct", "price_usd"] as const) {
    const f = b.facts.find((x) => x.key === k);
    if (f && typeof f.value === "number" && Number.isFinite(f.value)) figures[k] = { value: f.value, receipt: f.receipt };
  }
  return { at: b.asOf, pool: b.mainPool?.address ?? null, figures };
}

export function fmtSignal(key: string, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
}

export interface History { price: DailySeries; volume: DailySeries | null; sol: DailySeries; source: "coingecko_market_chart" | "onchain_ohlcv"; receipts: Receipt[] }

/**
 * Daily price and volume history: CoinGecko's listed-coin history when the token is listed
 * (the same data Ledger's study used), otherwise on-chain daily candles. SOL always comes from
 * the listed-coin history: the on-chain wrapped-SOL candles follow whichever pool CoinGecko
 * picks for it, which can be thin and stale.
 */
export async function fetchHistory(cg: CoinGecko, mint: string, coingeckoId: string | null): Promise<History | null> {
  if (coingeckoId) {
    const mc = await soft(cg.coinMarketChart(coingeckoId, "max"));
    const sol = await soft(cg.coinMarketChart("solana", "max"));
    if (mc && sol) return { price: fromMarketChart((mc.data as any).prices), volume: fromMarketChart((mc.data as any).total_volumes), sol: fromMarketChart((sol.data as any).prices), source: "coingecko_market_chart", receipts: [mc.receipt, sol.receipt] };
  }
  const oh = await soft(cg.tokenOhlcv(mint, "day", { limit: 1000 }));
  const sol = await soft(cg.coinMarketChart("solana", "max"));
  if (!oh || !sol) return null;
  const list = (oh.data as any).data?.attributes?.ohlcv_list ?? [];
  return { price: fromOhlcv(list), volume: new Map(list.map((r: number[]) => [dayOf(r[0]! * 1000), r[5]!])), sol: fromMarketChart((sol.data as any).prices), source: "onchain_ohlcv", receipts: [oh.receipt, sol.receipt] };
}
