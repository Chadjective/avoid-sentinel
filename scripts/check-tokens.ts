/**
 * Phase-0 check for the shared engine: fetch a few facts for five well-known
 * Solana meme tokens, then prove each fact can be traced back to the exact
 * response it came from (same SHA-256, same value at the same JSON path).
 *
 *   npm run check-tokens
 *
 * Prints facts and receipt ids only. Raw CoinGecko responses stay in the
 * git-ignored cache (max 24h) and are never written anywhere else.
 */
import { CoinGecko } from "../engine/src/coingecko.js";
import { DiskCache } from "../engine/src/cache.js";
import { loadConfig } from "../engine/src/config.js";
import { resolvePath, sha256, type Fact, type Sourced } from "../engine/src/receipts.js";

const TOKENS: Record<string, string> = {
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  WIF: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  POPCAT: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
  MEW: "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5",
  BOME: "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82",
};

const config = loadConfig();
// In a cloud session the key can be injected by the network proxy; a placeholder
// is then enough to get past the "missing key" check. It is never logged.
const apiKey = config.coingeckoApiKey || (process.env.CG_KEY_FROM_PROXY === "1" ? "injected-by-proxy" : "");
const cache = new DiskCache(config.cacheDir);
const cg = new CoinGecko({ apiKey, baseUrl: config.coingeckoBaseUrl, cache });

function fact(src: Sourced<any>, key: string, label: string, path: (string | number)[], unit?: string): Fact {
  const v = resolvePath(src.data, path);
  const value = v === undefined ? null : (v as Fact["value"]);
  return { key, label, value, unit, receipt: src.receipt, path };
}

function verify(f: Fact): "ok" | string {
  const entry = cache.get(`${f.receipt.source}|${f.receipt.url}`, 24 * 3600_000);
  if (!entry) return "no cached body";
  if (sha256(entry.body) !== f.receipt.bodySha256) return "hash mismatch";
  const again = resolvePath(JSON.parse(entry.body), f.path ?? []);
  return JSON.stringify(again ?? null) === JSON.stringify(f.value) ? "ok" : "value mismatch";
}

let failures = 0;
for (const [symbol, address] of Object.entries(TOKENS)) {
  const info = await cg.tokenInfo(address);
  const holders = await cg.holdersChart(address, "7");
  const pools = await cg.tokenPools(address);
  const a = ["data", "attributes"];
  const facts: Fact[] = [
    fact(info, "holders", "Holders", [...a, "holders", "count"]),
    fact(info, "gt_score", "GeckoTerminal score", [...a, "gt_score"]),
    fact(info, "mint_authority", "Mint authority", [...a, "mint_authority"]),
    fact(info, "freeze_authority", "Freeze authority", [...a, "freeze_authority"]),
    fact(info, "top10_pct", "Top 10 holders share", [...a, "holders", "distribution_percentage", "top_10"], "%"),
    fact(holders, "holders_latest", "Holders (latest chart point)", ["data", "attributes", "token_holders_list", -1, 1]),
    fact(pools, "top_pool", "Top pool address", ["data", 0, "attributes", "address"]),
    fact(pools, "top_pool_reserve", "Top pool liquidity", ["data", 0, "attributes", "reserve_in_usd"], "USD"),
  ];
  console.log(`\n${symbol}  ${address}`);
  for (const f of facts) {
    const result = verify(f);
    if (result !== "ok") failures++;
    const shown = typeof f.value === "string" && f.value.length > 24 ? f.value.slice(0, 24) + "…" : f.value;
    console.log(`  ${result === "ok" ? "✓" : "✗"} ${f.label.padEnd(30)} ${String(shown).padEnd(28)} receipt ${f.receipt.id}${f.receipt.fromCache ? " (cache)" : ""}${result === "ok" ? "" : "  <- " + result}`);
  }
}

const usage = await cg.usage();
console.log(`\nCredits used this month: ${resolvePath(usage.data, ["current_total_monthly_calls"]) ?? "?"}`);
console.log(failures === 0 ? "\nAll facts trace back to their receipts." : `\n${failures} fact(s) failed verification.`);
process.exit(failures === 0 ? 0 : 1);
