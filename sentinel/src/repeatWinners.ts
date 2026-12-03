/**
 * Repeat Winners feed: which wallets on Repeat Winners' list (wallets that won
 * on several Solana meme tokens) hold or recently traded this token, whether
 * they sold more than they bought, and whether any carry its "possible insider"
 * marker. Read from the sister product's `GET /api/token/<mint>`.
 *
 * Not measured by the study, so these are "watch" items only: they never
 * trigger a warning or a Solana record on their own. The request times out in a
 * few seconds and is cached in memory; when the service is down, still on its
 * first update or slow, the brief says "Repeat Winners not available" and goes on.
 */
import { makeReceipt, sha256, type Receipt } from "../../engine/src/receipts.js";
import type { WatchItem } from "./compare.js";

export const DEFAULT_REPEAT_WINNERS_URL = "https://repeat-winners-production.up.railway.app";
export const RW_TIMEOUT_MS = 4000;
/** Repeat Winners keeps a token check for five minutes; Sentinel keeps it ten. */
export const RW_CACHE_MS = 10 * 60_000;
/** After a failure, don't ask again for this long (so a down service costs one timeout, not one per brief). */
export const RW_FAIL_CACHE_MS = 2 * 60_000;

/** Net selling smaller than this (dust, fees) is not counted as selling. Sentinel's own cut-off. */
export const RW_MIN_NET_SOLD_USD = 10;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const RW_WATCH_RULES = {
  repeat_winners_selling: { label: "Repeat winners selling", describe: `at least one repeat-winner wallet sold at least $${RW_MIN_NET_SOLD_USD} more of this token than it bought over the last 7 days (Repeat Winners reads the trades of up to six of them)` },
  possible_insiders_selling: { label: "Possible insiders selling", describe: `at least one wallet with Repeat Winners' automatic "possible insider" marker sold at least $${RW_MIN_NET_SOLD_USD} more of this token than it bought over the last 7 days` },
} as const;

export interface RwWallet {
  address: string;
  rank: number | null;
  holdsNow: boolean;
  holdingUsd: number | null;
  /** Bought minus sold in USD; negative means it sold more than it bought. Null when Repeat Winners did not read its trades. */
  net24hUsd: number | null;
  net7dUsd: number | null;
  net7dPartial: boolean;
  possibleInsider: boolean;
  url: string;
  receipts: Receipt[];
}
export interface RwSide { wallets: number; netSoldUsd: number }

export type RepeatWinnersOut =
  | {
      available: true;
      url: string;
      checkedAt: string | null;
      listAsOf: string | null;
      /** How many wallets are on Repeat Winners' list. */
      listSize: number | null;
      /** Wallets on the list that hold, traded in the last 24 hours, or are top traders of this token. */
      matched: number;
      /** Of those, how many had their last 7 days of trades read. */
      checked: number;
      holding: number;
      sellers24h: RwSide;
      sellers7d: RwSide;
      buyers7d: number;
      possibleInsiders: number;
      insidersSelling7d: RwSide;
      wallets: RwWallet[];
      watch: WatchItem[];
      receipt: Receipt;
      receipts: Receipt[];
    }
  | { available: false; url: string; reason: string };

export type FetchFn = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const money = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
const isReceipt = (r: any): r is Receipt =>
  !!r && typeof r === "object" && typeof r.id === "string" && typeof r.url === "string" && /^https?:\/\//.test(r.url) && typeof r.fetchedAt === "string" && typeof r.bodySha256 === "string" && /^[0-9a-f]{64}$/.test(r.bodySha256) && typeof r.endpoint === "string";

export const tokenPageUrl = (base: string, mint: string) => `${base.replace(/\/+$/, "")}/#/?mint=${mint}`;
export const walletPageUrl = (base: string, wallet: string) => `${base.replace(/\/+$/, "")}/#/wallet/${wallet}`;

/** Turn Repeat Winners' token check into Sentinel's summary and watch items. Pure; tested with a fixed response. */
export function summarize(body: any, receipt: Receipt, base: string, mint: string): RepeatWinnersOut {
  const url = tokenPageUrl(base, mint);
  if (!body || typeof body !== "object") return { available: false, url, reason: "Repeat Winners sent an unreadable answer." };
  if (body.firstUpdateRunning) return { available: false, url, reason: "Repeat Winners is still building its first list of wallets." };
  if (!Array.isArray(body.matched) || (body.mint && body.mint !== mint)) return { available: false, url, reason: "Repeat Winners sent an unexpected answer." };

  const upstream: Record<string, Receipt> = {};
  for (const [id, r] of Object.entries(body.receipts ?? {})) if (isReceipt(r) && r.id === id) upstream[id] = r;
  const pick = (ids: unknown): Receipt[] => (Array.isArray(ids) ? ids.map((id) => upstream[String(id)]).filter((r): r is Receipt => !!r) : []);

  const wallets: RwWallet[] = (body.matched as any[])
    .filter((m) => m && typeof m.address === "string" && ADDRESS.test(m.address))
    .map((m) => {
      const why: unknown[] = Array.isArray(m.why) ? m.why : [];
      const netReceipts = pick(m.netReceiptIds), holdReceipts = pick(m.holdingReceiptIds);
      return {
        address: m.address,
        rank: fin(m.rank),
        holdsNow: why.includes("holds_now"),
        holdingUsd: fin(m.holdingUsd),
        net24hUsd: fin(m.net24h?.netUsd),
        net7dUsd: fin(m.net7d?.netUsd),
        net7dPartial: m.net7dPartial === true,
        possibleInsider: Array.isArray(m.insiderStatements) && m.insiderStatements.length > 0,
        url: walletPageUrl(base, m.address),
        receipts: [receipt, ...netReceipts, ...holdReceipts],
      };
    });

  const selling = (v: number | null) => v !== null && -v >= RW_MIN_NET_SOLD_USD;
  const side = (list: RwWallet[], key: "net24hUsd" | "net7dUsd"): RwSide => {
    const s = list.filter((w) => selling(w[key]));
    return { wallets: s.length, netSoldUsd: s.reduce((t, w) => t - (w[key] as number), 0) };
  };
  const checked = wallets.filter((w) => w.net7dUsd !== null);
  const sellers24h = side(checked, "net24hUsd");
  const sellers7d = side(checked, "net7dUsd");
  const insidersSelling7d = side(checked.filter((w) => w.possibleInsider), "net7dUsd");
  const receiptsOf = (list: RwWallet[]) => {
    const m = new Map<string, Receipt>();
    for (const w of list) for (const r of w.receipts) m.set(r.id, r);
    return [...m.values()];
  };
  const partial = (list: RwWallet[]) => (list.some((w) => w.net7dPartial) ? " For some wallets only the newest 300 trades were read." : "");

  const watch: WatchItem[] = [];
  if (sellers7d.wallets > 0) {
    const sellers = checked.filter((w) => selling(w.net7dUsd));
    const day = sellers24h.wallets > 0 ? `; ${sellers24h.wallets} in the last 24 hours, net ${money(sellers24h.netSoldUsd)} sold` : "; none in the last 24 hours";
    watch.push({
      rule: "repeat_winners_selling", label: RW_WATCH_RULES.repeat_winners_selling.label,
      text: `${sellers7d.wallets} of ${checked.length} repeat-winner wallet${checked.length === 1 ? "" : "s"} Repeat Winners checked sold more of this token than ${sellers7d.wallets === 1 ? "it" : "they"} bought in the last 7 days, net ${money(sellers7d.netSoldUsd)} sold${day}.${partial(sellers)}`,
      cutoff: RW_WATCH_RULES.repeat_winners_selling.describe, receipts: receiptsOf(sellers), link: url,
    });
  }
  if (insidersSelling7d.wallets > 0) {
    const ins = checked.filter((w) => w.possibleInsider && selling(w.net7dUsd));
    watch.push({
      rule: "possible_insiders_selling", label: RW_WATCH_RULES.possible_insiders_selling.label,
      text: `${insidersSelling7d.wallets} wallet${insidersSelling7d.wallets === 1 ? "" : "s"} with Repeat Winners' "possible insider" marker sold more of this token than ${insidersSelling7d.wallets === 1 ? "it" : "they"} bought in the last 7 days, net ${money(insidersSelling7d.netSoldUsd)} sold. The marker is an automatic rule on public on-chain data, not a finding about who owns the wallet.${partial(ins)}`,
      cutoff: RW_WATCH_RULES.possible_insiders_selling.describe, receipts: receiptsOf(ins), link: url,
    });
  }

  return {
    available: true, url,
    checkedAt: typeof body.checkedAt === "string" ? body.checkedAt : null,
    listAsOf: typeof body.listAsOf === "string" ? body.listAsOf : null,
    listSize: fin(body.repeatWinnersInList),
    matched: wallets.length, checked: checked.length,
    holding: wallets.filter((w) => w.holdsNow).length,
    sellers24h, sellers7d,
    buyers7d: checked.filter((w) => (w.net7dUsd ?? 0) >= RW_MIN_NET_SOLD_USD).length,
    possibleInsiders: wallets.filter((w) => w.possibleInsider).length,
    insidersSelling7d, wallets, watch, receipt,
    receipts: receiptsOf(wallets).length ? receiptsOf(wallets) : [receipt],
  };
}

/** Client for Repeat Winners' token check, with a short timeout and an in-memory cache. Never throws. */
export class RepeatWinnersClient {
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private readonly cache = new Map<string, { at: number; ttl: number; value: Promise<RepeatWinnersOut> }>();

  constructor(opts: { baseUrl?: string; timeoutMs?: number; fetchImpl?: FetchFn; now?: () => number } = {}) {
    this.base = (opts.baseUrl || DEFAULT_REPEAT_WINNERS_URL).replace(/\/+$/, "");
    this.timeoutMs = opts.timeoutMs ?? RW_TIMEOUT_MS;
    this.fetchFn = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchFn);
    this.now = opts.now ?? Date.now;
  }

  get baseUrl() { return this.base; }

  forToken(mint: string): Promise<RepeatWinnersOut> {
    const t = this.now();
    const hit = this.cache.get(mint);
    if (hit && t - hit.at < hit.ttl) return hit.value;
    const entry = { at: t, ttl: RW_CACHE_MS, value: Promise.resolve<RepeatWinnersOut>({ available: false, url: tokenPageUrl(this.base, mint), reason: "" }) };
    entry.value = this.fetchOnce(mint).then((v) => { if (!v.available) entry.ttl = RW_FAIL_CACHE_MS; return v; });
    this.cache.set(mint, entry);
    if (this.cache.size > 1000) for (const [k, v] of this.cache) if (t - v.at >= v.ttl) this.cache.delete(k);
    return entry.value;
  }

  private async fetchOnce(mint: string): Promise<RepeatWinnersOut> {
    const page = tokenPageUrl(this.base, mint);
    if (!ADDRESS.test(mint)) return { available: false, url: page, reason: "Not a Solana token address." };
    const url = `${this.base}/api/token/${mint}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(url, { headers: { accept: "application/json" }, signal: ctl.signal });
      const text = await res.text();
      if (res.status < 200 || res.status >= 300) return { available: false, url: page, reason: `Repeat Winners answered ${res.status}.` };
      const receipt = makeReceipt({ source: "repeat_winners", endpoint: "repeat_winners_token", url, fetchedAt: new Date(this.now()).toISOString(), bodySha256: sha256(text) });
      let body: unknown;
      try { body = JSON.parse(text); } catch { return { available: false, url: page, reason: "Repeat Winners sent an unreadable answer." }; }
      return summarize(body, receipt, this.base, mint);
    } catch {
      return { available: false, url: page, reason: ctl.signal.aborted ? `Repeat Winners did not answer within ${Math.round(this.timeoutMs / 1000)} seconds.` : "Repeat Winners could not be reached." };
    } finally {
      clearTimeout(timer);
    }
  }
}
