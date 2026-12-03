import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sha256, type Receipt } from "./receipts.js";

/**
 * CoinGecko's API terms (section 6.1, 5 Sept 2025) ask that stored data be
 * refreshed at least every 24 hours, so no entry is ever served older than this.
 */
export const MAX_CACHE_AGE_MS = 24 * 60 * 60 * 1000;

export interface CacheEntry {
  receipt: Receipt;
  body: string;
}

/** Saved API responses on local disk. The folder is git-ignored and never published. */
export class DiskCache {
  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  private fileFor(key: string): string {
    const h = sha256(key);
    return join(this.dir, h.slice(0, 2), `${h}.json`);
  }

  get(key: string, maxAgeMs: number): CacheEntry | undefined {
    const file = this.fileFor(key);
    if (!existsSync(file)) return undefined;
    let entry: CacheEntry;
    try {
      entry = JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
    } catch {
      return undefined;
    }
    const age = this.now() - Date.parse(entry.receipt.fetchedAt);
    if (!(age >= 0) || age > Math.min(maxAgeMs, MAX_CACHE_AGE_MS)) {
      rmSync(file, { force: true });
      return undefined;
    }
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    const file = this.fileFor(key);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify(entry));
  }
}
