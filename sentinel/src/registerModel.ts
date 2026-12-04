/**
 * Pre-register a warning model before it is used:
 *
 *   npm run register-model -- <model.json> [--dry-run]
 *
 * Records `avoid-sentinel-model:v1:<name>:<sha256>` on Solana (SOLANA_CLUSTER,
 * SOLANA_RPC_URL, SENTINEL_WALLET_SECRET or SENTINEL_WALLET_PATH) and keeps the
 * canonical model file in SENTINEL_DATA_DIR/models/. Run it where the server's
 * data directory lives, so the scorecard lists the model. --dry-run prints the
 * name, hash and memo and changes nothing.
 */
import { readFileSync } from "node:fs";
import { keypairFromSecret } from "./record.js";
import { settings } from "./settings.js";
import { solanaChain } from "./memoOnce.js";
import { modelMemo, prepareModel, registerModel } from "./models.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const fail = (m: string): never => { console.error(m); process.exit(1); };
if (!file) fail("Usage: npm run register-model -- <model.json> [--dry-run]");

let raw = "";
try { raw = readFileSync(file!, "utf8"); } catch { fail(`Cannot read ${file}.`); }
let m: ReturnType<typeof prepareModel>;
try { m = prepareModel(raw); } catch (e) { fail((e as Error).message); }

if (args.includes("--dry-run")) {
  console.log(`name    ${m!.name}\nsha256  ${m!.sha256}\nmemo    ${modelMemo(m!.name, m!.sha256)}\nDry run: nothing stored, nothing sent.`);
  process.exit(0);
}

const s = settings();
if (!s.walletSecret) fail("Registering needs a recording wallet (SENTINEL_WALLET_SECRET or SENTINEL_WALLET_PATH). Use --dry-run to see the hash only.");
const chain = solanaChain({ rpcUrl: s.rpcUrl, cluster: s.cluster, payer: keypairFromSecret(s.walletSecret!) });
const r = await registerModel({ raw, dataDir: s.dataDir, chain });
console.log(`name    ${r.name}\nsha256  ${r.sha256}\nmemo    ${r.memo}\nresult  ${r.result.action}${r.result.record.explorerUrl ? `\nsolana  ${r.result.record.explorerUrl}` : ""}${r.result.error ? `\nerror   ${r.result.error}` : ""}`);
process.exit(r.result.record.signature ? 0 : 1);
