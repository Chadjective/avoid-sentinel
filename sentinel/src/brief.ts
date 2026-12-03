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
import { evaluateSignals, type SignalResult, type Thresholds } from "./signals.js";

export type Decision = "quiet" | "brief" | "warning";
export interface Brief {
  token: { mint: string; name: string | null; symbol: string | null; coingeckoId: string | null };
  asOf: string;
  facts: Fact[];
  risks: { key: string; text: string; receipt: Receipt }[];
  signals: (SignalResult & { receipts: Receipt[] })[];
  avoid: { slug: string; url: string; trustScore: number | null; recentEvents: { date: string; event: string; source_url?: string }[]; receipt: Receipt } | null;
  decision: Decision;
  reasons: string[];
  priceSource: "coingecko_market_chart" | "onchain_ohlcv" | null;
  receipts: Receipt[];
}

/** AVOID.NET trust scores at or below this are shown as a risk flag. */
export const LOW_TRUST = 30;
const SOL_MINT = "So11111111111111111111111111111111111111112";

async function soft<T>(p: Promise<Sourced<T>>): Promise<Sourced<T> | null> {
  try { return await p; } catch (e) { if (e instanceof HttpError && (e.status === 400 || e.status === 404)) return null; throw e; }
}

export async function buildBrief(cg: CoinGecko, avoid: AvoidClient, mint: string, opts: { thresholds: Thresholds | null; now?: () => number; avoidSiteUrl?: string; recentDays?: number }): Promise<Brief> {
  const now = opts.now ?? Date.now;
  const today = dayOf(now());
  const receipts = new Map<string, Receipt>();
  const keep = <T>(s: Sourced<T> | null) => { if (s) receipts.set(s.receipt.id, s.receipt); return s; };
  const facts: Fact[] = [];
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

  // Fixed risk flags: not measured by the study, reported as plain facts.
  const risks: Brief["risks"] = [];
  if (info && attr) {
    if (attr.mint_authority && attr.mint_authority !== "no") risks.push({ key: "mint_authority", text: "The creator can still mint more tokens (mint authority is active).", receipt: info.receipt });
    if (attr.freeze_authority && attr.freeze_authority !== "no") risks.push({ key: "freeze_authority", text: "The creator can freeze wallets (freeze authority is active).", receipt: info.receipt });
    if (attr.is_honeypot === "yes" || attr.is_honeypot === true) risks.push({ key: "honeypot", text: "Flagged as a honeypot: buyers may be unable to sell.", receipt: info.receipt });
  }

  // Price and volume history: CoinGecko's listed-coin history when the token is listed
  // (the same data Ledger's study used), otherwise on-chain daily candles.
  let series: { price: DailySeries; volume: DailySeries | null } | null = null;
  let priceSource: Brief["priceSource"] = null;
  const historyReceipts: Receipt[] = [];
  let solSeries: DailySeries = new Map();
  if (coingeckoId) {
    const mc = keep(await soft(cg.coinMarketChart(coingeckoId, "max")));
    const sol = keep(await soft(cg.coinMarketChart("solana", "max")));
    if (mc && sol) {
      series = { price: fromMarketChart((mc.data as any).prices), volume: fromMarketChart((mc.data as any).total_volumes) };
      solSeries = fromMarketChart((sol.data as any).prices);
      priceSource = "coingecko_market_chart"; historyReceipts.push(mc.receipt, sol.receipt);
    }
  }
  if (!series) {
    const oh = keep(await soft(cg.tokenOhlcv(mint, "day", { limit: 1000 })));
    const sol = keep(await soft(cg.tokenOhlcv(SOL_MINT, "day", { limit: 1000 })));
    if (oh && sol) {
      const list = (oh.data as any).data?.attributes?.ohlcv_list ?? [];
      series = { price: fromOhlcv(list), volume: new Map(list.map((r: number[]) => [dayOf(r[0]! * 1000), r[5]!])) };
      solSeries = fromOhlcv((sol.data as any).data?.attributes?.ohlcv_list ?? []);
      priceSource = "onchain_ohlcv"; historyReceipts.push(oh.receipt, sol.receipt);
    }
  }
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
  if (past) risks.push({ key: "collapsed", text: `Already collapsed: ${fmtSignal(past.key, past.value)} from its highest daily price.`, receipt: past.receipts[0]! });
  const reasons: string[] = [];
  for (const s of signals.filter((s) => s.fired)) reasons.push(`${s.label}: ${fmtSignal(s.key, s.value)} (fires ${s.threshold!.direction} ${fmtSignal(s.key, s.threshold!.threshold)})`);
  for (const e of avoidOut?.recentEvents ?? []) reasons.push(`New on AVOID.NET (${e.date}): ${e.event}`);
  const decision: Decision = reasons.length ? "warning" : risks.length ? "brief" : "quiet";

  return {
    token: { mint, name: attr?.name ?? null, symbol: attr?.symbol ?? null, coingeckoId },
    asOf: new Date(now()).toISOString(), facts, risks, signals, avoid: avoidOut, decision, reasons, priceSource,
    receipts: [...receipts.values()],
  };
}

export function fmtSignal(key: string, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
}
