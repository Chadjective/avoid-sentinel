import type { DiskCache } from "./cache.js";
import { RateLimiter, type FetchLike, type RetryOptions } from "./http.js";
import type { Sourced } from "./receipts.js";
import { SourceClient } from "./source.js";

export interface AvoidMatch {
  slug: string;
  entity_name: string;
  trust_score: number | null;
  status: string;
  updated_at: string;
}

export interface AvoidTimelineEvent {
  date: string;
  event: string;
  source?: string;
  source_url?: string;
  date_original?: string;
  date_evidence?: string;
}

export interface AvoidInvestigation {
  slug: string;
  entity_name: string;
  trust_score: number | null;
  summary?: string;
  timeline?: AvoidTimelineEvent[];
  addresses?: unknown[];
  created_at: string;
  updated_at: string;
}

/** Read-only client for AVOID.NET's public API. No key needed; it is rate limited, so we stay gentle. */
export class AvoidClient {
  private readonly http: SourceClient;

  constructor(opts: { baseUrl?: string; cache?: DiskCache; fetchImpl?: FetchLike; retry?: RetryOptions; now?: () => number } = {}) {
    this.http = new SourceClient({
      source: "avoid",
      baseUrl: opts.baseUrl ?? "https://avoid.net",
      cache: opts.cache,
      limiter: new RateLimiter(30),
      fetchImpl: opts.fetchImpl,
      retry: opts.retry,
      now: opts.now,
    });
  }

  lookupByAddress(address: string): Promise<Sourced<{ matches: AvoidMatch[]; total: number }>> {
    return this.http.get("avoid_lookup", "/api/v1/lookup", { address }, 60 * 60_000);
  }

  investigation(slug: string): Promise<Sourced<{ investigation: AvoidInvestigation }>> {
    return this.http.get("avoid_investigation", `/api/v1/investigations/${encodeURIComponent(slug)}`, {}, 60 * 60_000);
  }

  /** The page for a token address with its timeline, or null when AVOID has no page. */
  async pageForToken(address: string): Promise<Sourced<AvoidInvestigation> | null> {
    const found = await this.lookupByAddress(address);
    const first = found.data.matches?.[0];
    if (!first) return null;
    const page = await this.investigation(first.slug);
    return { data: page.data.investigation, receipt: page.receipt };
  }
}
