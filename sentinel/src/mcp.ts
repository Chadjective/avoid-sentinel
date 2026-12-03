/**
 * AVOID Sentinel as an MCP server (stdio), so Claude or another assistant can
 * call it as a tool. Every answer carries the receipts of the data behind it.
 *
 *   npm run mcp
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildBrief } from "./brief.js";
import { renderBrief } from "./render.js";
import { Watchlist, runCheck } from "./watchlist.js";
import { verifyOnSolana } from "./record.js";
import { clients, settings } from "./settings.js";

const s = settings();
const { cg, avoid, thresholds } = clients();
const wl = new Watchlist(s.dataDir);
const mint = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "a Solana token address");
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

const server = new McpServer({ name: "avoid-sentinel", version: "0.1.0" });
// The SDK's generic types recurse too deeply for tsc with these schemas; the runtime check is zod's.
const tool = server.tool.bind(server) as (...a: any[]) => void;

tool("brief_token", "Risk brief for one Solana token: holders, concentration, liquidity, measured warning signs from Long Tail Ledger's study of 3,800+ meme tokens, and AVOID.NET's sourced page. Every figure has a receipt.",
  { mint }, async ({ mint }: { mint: string }) => text(renderBrief(await buildBrief(cg, avoid, mint, { thresholds, avoidSiteUrl: s.avoidSiteUrl }))));

tool("watch_tokens", "Add Solana token addresses to the watchlist.", { mints: z.array(mint).min(1).max(50) },
  async ({ mints }: { mints: string[] }) => text(`Watching ${wl.add(mints).length} tokens.`));

tool("check_watchlist", "Check every watched token now and report briefs and any new warnings. Does not write to Solana.", {},
  async () => { const r = await runCheck({ cg, avoid, thresholds, watchlist: wl, record: false, avoidSiteUrl: s.avoidSiteUrl });
    return text([...r.briefs.map((b) => `${b.decision}: ${b.token.symbol ?? "?"} ${b.token.mint}${b.reasons.length ? " — " + b.reasons.join("; ") : ""}`), ...r.issued.map((w) => `New warning ${w.fingerprint}`)].join("\n") || "Watchlist is empty."); });

tool("list_warnings", "Every warning Sentinel has issued, with its fingerprint and Solana record.", {},
  async () => text(JSON.stringify(wl.warnings().map((w) => ({ fingerprint: w.fingerprint, mint: w.warning.mint, symbol: w.warning.symbol, issuedAt: w.warning.issuedAt, reasons: w.warning.reasons, solana: w.record?.explorerUrl ?? null })), null, 1)));

tool("verify_warning", "Check that a warning (by fingerprint) was recorded on Solana in the given transaction.", { fingerprint: z.string().regex(/^[0-9a-f]{64}$/), signature: z.string() },
  async ({ fingerprint, signature }: { fingerprint: string; signature: string }) => { const w = wl.warnings().find((x) => x.fingerprint === fingerprint); if (!w) return text("No warning with that fingerprint here.");
    const v = await verifyOnSolana(w.warning, signature, s.rpcUrl); return text(v.ok ? `Verified: recorded at ${v.blockTime}.` : `Not verified. Memo found: ${v.memo ?? "none"}`); });

await server.connect(new StdioServerTransport());
