/** Settings from environment variables first, then a local .env file. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDotEnv, loadConfig } from "../../engine/src/config.js";
import { CoinGecko } from "../../engine/src/coingecko.js";
import { AvoidClient } from "../../engine/src/avoid.js";
import { DiskCache } from "../../engine/src/cache.js";
import { loadThresholds } from "./signals.js";
import { DEFAULT_REPEAT_WINNERS_URL, RepeatWinnersClient } from "./repeatWinners.js";

export function settings(cwd = process.cwd()) {
  const file = join(cwd, ".env");
  const env = { ...(existsSync(file) ? parseDotEnv(readFileSync(file, "utf8")) : {}), ...process.env };
  const cluster = env.SOLANA_CLUSTER || "devnet";
  return {
    cluster,
    rpcUrl: env.SOLANA_RPC_URL || (cluster === "mainnet-beta" ? "https://api.mainnet-beta.solana.com" : `https://api.${cluster}.solana.com`),
    walletSecret: env.SENTINEL_WALLET_SECRET || (env.SENTINEL_WALLET_PATH && existsSync(env.SENTINEL_WALLET_PATH) ? readFileSync(env.SENTINEL_WALLET_PATH, "utf8") : null),
    dataDir: env.SENTINEL_DATA_DIR || join(cwd, "data"),
    avoidSiteUrl: env.AVOID_API_BASE || "https://avoid.net",
    repeatWinnersUrl: env.REPEAT_WINNERS_URL || DEFAULT_REPEAT_WINNERS_URL,
  };
}

export function clients(cwd = process.cwd()) {
  const config = loadConfig({ cwd });
  const apiKey = config.coingeckoApiKey || (process.env.CG_KEY_FROM_PROXY === "1" ? "injected-by-proxy" : "");
  if (!apiKey) {
    // One clear line instead of a stack trace when someone runs it without a key.
    console.error("COINGECKO_PRO_API_KEY is not set. Copy .env.example to .env, add your CoinGecko API key, and run this again.");
    process.exit(1);
  }
  const cache = new DiskCache(join(cwd, config.cacheDir));
  return {
    cg: new CoinGecko({ apiKey, baseUrl: config.coingeckoBaseUrl, cache }),
    avoid: new AvoidClient({ baseUrl: config.avoidApiBase, cache }),
    thresholds: loadThresholds(join(cwd, "data/thresholds.json")),
    repeatWinners: new RepeatWinnersClient({ baseUrl: settings(cwd).repeatWinnersUrl }),
  };
}
