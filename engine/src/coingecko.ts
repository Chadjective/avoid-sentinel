import type { DiskCache } from "./cache.js";
import { RateLimiter, type FetchLike, type RetryOptions } from "./http.js";
import type { Sourced } from "./receipts.js";
import { SourceClient } from "./source.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** How long each kind of response may be reused. All stay under the 24-hour cap. */
export const TTL = {
  price: 1 * MIN,
  trades: 5 * MIN,
  trending: 5 * MIN,
  liquidity: 30 * MIN,
  tokenInfo: 1 * HOUR,
  traders: 1 * HOUR,
  wallet: 1 * HOUR,
  ohlcv: 1 * HOUR,
  holders: 6 * HOUR,
  pools: 6 * HOUR,
  history: 6 * HOUR,
  lists: 12 * HOUR,
} as const;

export const NETWORK = "solana";

export interface CoinGeckoOptions {
  apiKey: string;
  baseUrl?: string;
  cache?: DiskCache;
  /** Requests per minute; the Analyst plan allows 500. Default leaves headroom. */
  perMinute?: number;
  fetchImpl?: FetchLike;
  retry?: RetryOptions;
  now?: () => number;
}

type OhlcvTimeframe = "day" | "hour" | "minute";

/** Typed access to the CoinGecko Pro API endpoints the four entries use. */
export class CoinGecko {
  private readonly http: SourceClient;

  constructor(opts: CoinGeckoOptions) {
    if (!opts.apiKey) throw new Error("COINGECKO_PRO_API_KEY is not set. Copy .env.example to .env and add your key.");
    this.http = new SourceClient({
      source: "coingecko",
      baseUrl: opts.baseUrl ?? "https://pro-api.coingecko.com/api/v3",
      headers: { "x-cg-pro-api-key": opts.apiKey },
      cache: opts.cache,
      limiter: new RateLimiter(opts.perMinute ?? 400),
      fetchImpl: opts.fetchImpl,
      retry: opts.retry,
      now: opts.now,
    });
  }

  // ---- On-chain tokens ----
  tokenInfo(address: string): Promise<Sourced<any>> {
    return this.http.get("token_info", `/onchain/networks/${NETWORK}/tokens/${address}/info`, {}, TTL.tokenInfo);
  }
  holdersChart(address: string, days: "7" | "30" | "max" = "max"): Promise<Sourced<any>> {
    return this.http.get("holders_chart", `/onchain/networks/${NETWORK}/tokens/${address}/holders_chart`, { days }, TTL.holders);
  }
  topHolders(address: string): Promise<Sourced<any>> {
    return this.http.get("top_holders", `/onchain/networks/${NETWORK}/tokens/${address}/top_holders`, {}, TTL.holders);
  }
  topTraders(address: string, opts: { traders?: number | "max"; sort?: string; labels?: boolean } = {}): Promise<Sourced<any>> {
    return this.http.get(
      "top_traders",
      `/onchain/networks/${NETWORK}/tokens/${address}/top_traders`,
      { traders: opts.traders ?? 20, sort: opts.sort, include_address_label: opts.labels ?? true },
      TTL.traders,
    );
  }
  tokenPools(address: string): Promise<Sourced<any>> {
    return this.http.get("token_pools", `/onchain/networks/${NETWORK}/tokens/${address}/pools`, {}, TTL.pools);
  }
  tokenPrice(addresses: string[]): Promise<Sourced<any>> {
    return this.http.get("token_price", `/onchain/simple/networks/${NETWORK}/token_price/${addresses.join(",")}`, { include_24hr_price_change: true }, TTL.price);
  }
  tokenOhlcv(address: string, timeframe: OhlcvTimeframe, opts: { aggregate?: number; limit?: number; beforeTimestamp?: number } = {}): Promise<Sourced<any>> {
    return this.http.get(
      "token_ohlcv",
      `/onchain/networks/${NETWORK}/tokens/${address}/ohlcv/${timeframe}`,
      { aggregate: opts.aggregate, limit: opts.limit ?? 1000, before_timestamp: opts.beforeTimestamp },
      TTL.ohlcv,
    );
  }
  tokenTrades(address: string, opts: { from?: string; to?: string } = {}): Promise<Sourced<any>> {
    const range = opts.from || opts.to;
    return this.http.get(
      range ? "token_trades_range" : "token_trades",
      `/onchain/networks/${NETWORK}/tokens/${address}/trades${range ? "/range" : ""}`,
      { from: opts.from, to: opts.to },
      TTL.trades,
    );
  }

  // ---- On-chain pools ----
  liquidityEvents(pool: string, opts: { kind?: "add" | "remove"; perPage?: number; cursor?: string } = {}): Promise<Sourced<any>> {
    return this.http.get(
      "liquidity_events",
      `/onchain/networks/${NETWORK}/pools/${pool}/liquidity_events`,
      { kind: opts.kind, per_page: opts.perPage ?? 50, cursor: opts.cursor },
      TTL.liquidity,
    );
  }
  trendingPools(): Promise<Sourced<any>> {
    return this.http.get("trending_pools", `/onchain/networks/${NETWORK}/trending_pools`, {}, TTL.trending);
  }

  // ---- On-chain wallets ----
  walletPnl(address: string, opts: { page?: number; perPage?: number; sort?: string } = {}): Promise<Sourced<any>> {
    return this.http.get("wallet_pnl", `/onchain/wallets/${address}/pnl`, { networks: NETWORK, page: opts.page, per_page: opts.perPage ?? 300, sort: opts.sort }, TTL.wallet);
  }
  walletBalances(address: string, opts: { page?: number; perPage?: number } = {}): Promise<Sourced<any>> {
    return this.http.get("wallet_balances", `/onchain/wallets/${address}/balances`, { networks: NETWORK, page: opts.page, per_page: opts.perPage ?? 100 }, TTL.wallet);
  }
  walletTrades(address: string, opts: { token?: string; from?: string; to?: string; cursor?: string; perPage?: number } = {}): Promise<Sourced<any>> {
    return this.http.get(
      "wallet_trades",
      `/onchain/networks/${NETWORK}/wallets/${address}/trades`,
      { token: opts.token, from: opts.from, to: opts.to, cursor: opts.cursor, per_page: opts.perPage ?? 300 },
      TTL.wallet,
    );
  }

  // ---- Listed coins ----
  /** Daily points by default; `interval: null` lets CoinGecko choose (hourly for 2 to 90 days). */
  coinMarketChart(coinId: string, days: number | "max" = "max", interval: "daily" | null = "daily"): Promise<Sourced<any>> {
    return this.http.get("coin_market_chart", `/coins/${coinId}/market_chart`, { vs_currency: "usd", days, interval: interval ?? undefined }, interval ? TTL.history : TTL.ohlcv);
  }
  coinsMarkets(opts: { category?: string; page?: number; perPage?: number } = {}): Promise<Sourced<any>> {
    return this.http.get("coins_markets", `/coins/markets`, { vs_currency: "usd", category: opts.category, page: opts.page ?? 1, per_page: opts.perPage ?? 250 }, TTL.lists);
  }
  coinsList(includePlatform = true): Promise<Sourced<any>> {
    return this.http.get("coins_list", `/coins/list`, { include_platform: includePlatform }, TTL.lists);
  }

  /** Plan limits and calls used this month. Never cached. */
  usage(): Promise<Sourced<any>> {
    return this.http.get("key", `/key`, {}, 0);
  }
}
