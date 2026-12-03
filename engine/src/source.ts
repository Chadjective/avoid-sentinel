import { DiskCache } from "./cache.js";
import { getText, RateLimiter, type FetchLike, type RetryOptions } from "./http.js";
import { makeReceipt, sha256, type Source, type Sourced } from "./receipts.js";

export interface SourceClientOptions {
  source: Source;
  baseUrl: string;
  headers?: Record<string, string>;
  cache?: DiskCache;
  limiter?: RateLimiter;
  fetchImpl?: FetchLike;
  retry?: RetryOptions;
  now?: () => number;
}

export type Query = Record<string, string | number | boolean | undefined>;

export function buildUrl(baseUrl: string, path: string, query: Query = {}): string {
  const url = new URL(baseUrl.replace(/\/+$/, "") + path);
  for (const [k, v] of Object.entries(query).sort(([a], [b]) => a.localeCompare(b))) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/**
 * Shared GET-with-receipt logic. Secrets travel only in headers, so the URL in a
 * receipt is always safe to show.
 */
export class SourceClient {
  private readonly fetchImpl: FetchLike;
  private readonly retry: RetryOptions;
  private readonly now: () => number;

  constructor(private readonly opts: SourceClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.retry = opts.retry ?? { retries: 4, baseDelayMs: 1000 };
    this.now = opts.now ?? Date.now;
  }

  async get<T>(endpoint: string, path: string, query: Query, maxAgeMs: number): Promise<Sourced<T>> {
    const url = buildUrl(this.opts.baseUrl, path, query);
    const cacheKey = `${this.opts.source}|${url}`;
    if (this.opts.cache && maxAgeMs > 0) {
      const hit = this.opts.cache.get(cacheKey, maxAgeMs);
      if (hit) return { data: JSON.parse(hit.body) as T, receipt: { ...hit.receipt, fromCache: true } };
    }
    await this.opts.limiter?.take();
    const { text } = await getText(this.fetchImpl, url, { accept: "application/json", ...(this.opts.headers ?? {}) }, url, this.retry);
    const data = JSON.parse(text) as T;
    const receipt = makeReceipt({
      source: this.opts.source,
      endpoint,
      url,
      fetchedAt: new Date(this.now()).toISOString(),
      bodySha256: sha256(text),
    });
    this.opts.cache?.set(cacheKey, { receipt, body: text });
    return { data, receipt };
  }
}
