/** A sliding-window limiter: at most `perMinute` requests in any 60 seconds. */
export class RateLimiter {
  private stamps: number[] = [];
  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  async take(): Promise<void> {
    for (;;) {
      const t = this.now();
      this.stamps = this.stamps.filter((s) => t - s < 60_000);
      if (this.stamps.length < this.perMinute) {
        this.stamps.push(t);
        return;
      }
      await this.sleep(60_000 - (t - this.stamps[0]!) + 5);
    }
  }
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly url: string,
    public readonly bodySnippet: string,
  ) {
    super(`HTTP ${status} for ${url}: ${bodySnippet}`);
  }
}

export interface FetchTextResult {
  status: number;
  text: string;
}

export type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * GET a URL, retrying rate limits, server errors and network failures with
 * exponential backoff (honouring Retry-After). Other 4xx answers are returned
 * as an HttpError at once: retrying them would only waste credits.
 * `safeUrl` is the URL as it may appear in errors and logs (no secrets).
 */
export async function getText(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  safeUrl: string,
  opts: RetryOptions,
): Promise<FetchTextResult> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastError: unknown;
  for (let attempt = 0; attempt <= opts.retries; attempt++) {
    try {
      const res = await fetchImpl(url, { headers });
      const text = await res.text();
      if (res.status >= 200 && res.status < 300) return { status: res.status, text };
      if (!RETRYABLE.has(res.status) || attempt === opts.retries) {
        throw new HttpError(res.status, safeUrl, text.slice(0, 200));
      }
      const retryAfter = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : opts.baseDelayMs * 2 ** attempt;
      lastError = new HttpError(res.status, safeUrl, text.slice(0, 200));
      await sleep(wait);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastError = err;
      if (attempt === opts.retries) break;
      await sleep(opts.baseDelayMs * 2 ** attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Request failed: ${safeUrl}`);
}
