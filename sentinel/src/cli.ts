/**
 * AVOID Sentinel command line.
 *
 *   npm run brief -- <mint> [--json]
 *   npm run watch -- add <mint...> | list | remove <mint> | check [--record]
 *   npm run sentinel -- verify <warning.json> <signature>
 *   npm run sentinel -- wallet new <path>      (a new recording wallet, for devnet testing)
 *   npm run sentinel -- wallet address
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { buildBrief } from "./brief.js";
import { renderBrief } from "./render.js";
import { Watchlist, runCheck } from "./watchlist.js";
import { keypairFromSecret, verifyOnSolana } from "./record.js";
import { clients, settings } from "./settings.js";
import { attachChanges, SnapshotStore } from "./compare.js";
import { postToTelegram, telegramConfig } from "./telegram.js";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const [cmd, ...args] = process.argv.slice(2);
const s = settings();
const fail = (m: string) => { console.error(m); process.exit(1); };

if (cmd === "brief") {
  const mint = args.find((a) => !a.startsWith("--")) ?? fail("Usage: npm run brief -- <token address>");
  if (!MINT.test(mint!)) fail("That is not a Solana token address.");
  const { cg, avoid, thresholds, repeatWinners } = clients();
  const b = attachChanges(new SnapshotStore(s.dataDir), await buildBrief(cg, avoid, mint!, { thresholds, avoidSiteUrl: s.avoidSiteUrl, repeatWinners }));
  console.log(args.includes("--json") ? JSON.stringify(b, null, 1) : renderBrief(b));
} else if (cmd === "watch") {
  const wl = new Watchlist(s.dataDir);
  const [sub, ...rest] = args;
  if (sub === "add") { const bad = rest.filter((m) => !MINT.test(m)); if (bad.length) fail(`Not token addresses: ${bad.join(", ")}`); console.log(wl.add(rest).map((e) => e.mint).join("\n")); }
  else if (sub === "remove") { wl.remove(rest[0] ?? ""); console.log("Removed."); }
  else if (sub === "list") { for (const e of wl.list()) console.log(`${e.mint}  ${e.lastDecision ?? "not checked"}  ${e.lastCheckedAt ?? ""}`); }
  else if (sub === "check") {
    const { cg, avoid, thresholds } = clients();
    const record = rest.includes("--record");
    if (record && !s.walletSecret) fail("--record needs SENTINEL_WALLET_SECRET (or SENTINEL_WALLET_PATH) in the environment.");
    // Telegram alerts go out only with --record, the same runs that write to Solana.
    const tg = record ? telegramConfig(process.env) : null;
    const r = await runCheck({ cg, avoid, thresholds, watchlist: wl, record, solana: { rpcUrl: s.rpcUrl, cluster: s.cluster, walletSecret: s.walletSecret }, avoidSiteUrl: s.avoidSiteUrl, notify: tg ? (w) => postToTelegram(w, tg) : undefined });
    for (const b of r.briefs) console.log(`${b.decision.padEnd(8)} ${b.token.symbol ?? "?"} ${b.token.mint}${b.reasons.length ? "\n         " + b.reasons.join("\n         ") : ""}`);
    for (const w of r.issued) console.log(`\nNew warning ${w.fingerprint.slice(0, 16)}… for ${w.warning.symbol}: ${w.record ? w.record.explorerUrl : w.recordError ? "recording failed: " + w.recordError : "not recorded (run with --record)"}`);
  } else fail("Usage: npm run watch -- add <mint...> | list | remove <mint> | check [--record]");
} else if (cmd === "verify") {
  const [file, sig] = args; if (!file || !sig) fail("Usage: npm run sentinel -- verify <warning.json> <signature>");
  const data = JSON.parse(readFileSync(file!, "utf8")); const w = data.warning ?? data;
  const v = await verifyOnSolana(w, sig!, s.rpcUrl);
  console.log(v.ok ? `Verified: this warning was recorded on Solana (${s.cluster}) at ${v.blockTime}.` : `Not verified. Memo found: ${v.memo ?? "none"}`);
  process.exit(v.ok ? 0 : 1);
} else if (cmd === "wallet") {
  if (args[0] === "new") {
    const path = args[1] ?? fail("Usage: npm run sentinel -- wallet new <path>");
    if (existsSync(path!)) fail("That file exists; not overwriting a wallet.");
    const kp = Keypair.generate(); writeFileSync(path!, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    console.log(`New wallet saved to ${path}. Address: ${kp.publicKey.toBase58()}`);
  } else if (args[0] === "address") {
    if (!s.walletSecret) fail("No wallet configured."); console.log(keypairFromSecret(s.walletSecret!).publicKey.toBase58());
  } else fail("Usage: npm run sentinel -- wallet new <path> | address");
} else {
  fail("Commands: brief, watch, verify, wallet. See the README.");
}
