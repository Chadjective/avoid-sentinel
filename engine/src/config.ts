import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Settings for the engine. Environment variables win; a `.env` file in the
 * working directory fills any gaps. The API key is never logged or returned
 * in receipts.
 */
export interface EngineConfig {
  coingeckoApiKey: string | undefined;
  coingeckoBaseUrl: string;
  avoidApiBase: string;
  cacheDir: string;
}

export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2] ?? "";
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[m[1]!] = value;
  }
  return out;
}

export function loadConfig(opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): EngineConfig {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const dotenvPath = resolve(cwd, ".env");
  const file = existsSync(dotenvPath) ? parseDotEnv(readFileSync(dotenvPath, "utf8")) : {};
  const pick = (k: string) => (env[k] && env[k]!.length > 0 ? env[k] : file[k]);
  return {
    coingeckoApiKey: pick("COINGECKO_PRO_API_KEY"),
    coingeckoBaseUrl: pick("COINGECKO_BASE_URL") ?? "https://pro-api.coingecko.com/api/v3",
    avoidApiBase: (pick("AVOID_API_BASE") ?? "https://avoid.net").replace(/\/+$/, ""),
    cacheDir: resolve(cwd, pick("ENGINE_CACHE_DIR") ?? ".cache/api"),
  };
}
