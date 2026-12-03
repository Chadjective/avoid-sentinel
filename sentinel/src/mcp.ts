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
import { attachChanges, SnapshotStore, WATCH_RULES } from "./compare.js";
import { RW_WATCH_RULES } from "./repeatWinners.js";
import { Outcomes } from "./outcomes.js";
import { MEASURES } from "./signals.js";
import { pct } from "./wording.js";

const s = settings();
const { cg, avoid, thresholds, repeatWinners } = clients();
const wl = new Watchlist(s.dataDir);
const snapshots = new SnapshotStore(s.dataDir);
const outcomes = new Outcomes(cg);
const mint = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "a Solana token address");
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

const server = new McpServer({ name: "avoid-sentinel", version: "0.1.0" });
// The SDK's generic types recurse too deeply for tsc with these schemas; the runtime check is zod's.
const tool = server.tool.bind(server) as (...a: any[]) => void;

tool("brief_token", "Risk brief for one Solana token: holders, concentration, liquidity, the largest sellers and buyers, change since Sentinel last looked, which repeat-winner wallets (from Repeat Winners) hold or are selling it, measured warning signs from Long Tail Ledger's study of 3,800+ meme tokens, and AVOID.NET's sourced page. Every figure has a receipt.",
  { mint }, async ({ mint }: { mint: string }) => text(renderBrief(attachChanges(snapshots, await buildBrief(cg, avoid, mint, { thresholds, avoidSiteUrl: s.avoidSiteUrl, repeatWinners })))));

tool("watch_tokens", "Add Solana token addresses to the watchlist.", { mints: z.array(mint).min(1).max(50) },
  async ({ mints }: { mints: string[] }) => text(`Watching ${wl.add(mints).length} tokens.`));

tool("check_watchlist", "Check every watched token now and report briefs and any new warnings. Does not write to Solana.", {},
  async () => { const r = await runCheck({ cg, avoid, thresholds, watchlist: wl, record: false, avoidSiteUrl: s.avoidSiteUrl });
    return text([...r.briefs.map((b) => `${b.decision}: ${b.token.symbol ?? "?"} ${b.token.mint}${b.reasons.length ? " — " + b.reasons.join("; ") : ""}`), ...r.issued.map((w) => `New warning ${w.fingerprint}`)].join("\n") || "Watchlist is empty."); });

tool("unwatch_token", "Remove a Solana token address from the watchlist.", { mint },
  async ({ mint }: { mint: string }) => { wl.remove(mint); return text(`Watching ${wl.list().length} tokens.`); });

tool("list_warnings", "Warnings Sentinel has issued (newest first), with fingerprint and Solana record. With price_after, adds the token's price change since each warning, in dollars and against SOL (one CoinGecko call per token).",
  { since: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(), price_after: z.boolean().optional() },
  async ({ since, price_after }: { since?: string; price_after?: boolean }) => {
    const list = wl.warnings().filter((w) => !since || w.warning.issuedAt >= since).sort((a, b) => b.warning.issuedAt.localeCompare(a.warning.issuedAt));
    const after = price_after ? new Map((await outcomes.forWarnings(list)).map((o) => [o.fingerprint, o])) : null;
    return text(JSON.stringify(list.map((w) => {
      const o = after?.get(w.fingerprint);
      return { fingerprint: w.fingerprint, mint: w.warning.mint, symbol: w.warning.symbol, issuedAt: w.warning.issuedAt, reasons: w.warning.reasons, solana: w.record?.explorerUrl ?? null,
        ...(o ? { priceAfter: o.change === null ? { note: o.note } : { since: o.before!.token.time, latest: o.latest!.token.time, change: pct(o.change), againstSol: pct(o.vsSol!), receipts: o.receipts.map((r) => r.url) } } : {}) };
    }), null, 1));
  });

tool("explain_rule", "What a warning rule measures and the study figures behind its threshold. Rules: price_vs_sol_14d, from_peak_so_far, holders_14d, volume_trend_7d, and the unmeasured watch rules liquidity_pulled, supply_concentrating, developer_share_falling, repeat_winners_selling, possible_insiders_selling.",
  { rule: z.string().max(40) }, async ({ rule }: { rule: string }) => {
    const t = thresholds?.rules[rule];
    if (MEASURES[rule]) return text(t
      ? `${MEASURES[rule]!.label}. Warns when ${t.direction} ${pct(t.threshold, 2)}. In Long Tail Ledger's study it fired in the 14 days ending a week before ${Math.round(t.hitRate * 100)}% of ${t.cases.collapsed} collapses, and on ${Math.round(t.falseAlarmRate * 100)}% of ${t.cases.control} tokens that never collapsed.`
      : `${MEASURES[rule]!.label}. No measured threshold: shown for information only.`);
    const w = (WATCH_RULES as Record<string, { label: string; describe: string }>)[rule];
    const rw = (RW_WATCH_RULES as Record<string, { label: string; describe: string }>)[rule];
    if (rw) return text(`${rw.label}: a watch item when ${rw.describe}. Read from Repeat Winners (a sister product). Not measured by the study; it never triggers a warning or a Solana record on its own.`);
    if (w) return text(`${w.label}: a watch item when the ${w.describe}. Not measured by the study (no data covered it); it is Sentinel's own cut-off and never triggers a warning or a Solana record on its own.`);
    return text("Unknown rule.");
  });

tool("verify_warning", "Check that a warning (by fingerprint) was recorded on Solana in the given transaction.", { fingerprint: z.string().regex(/^[0-9a-f]{64}$/), signature: z.string() },
  async ({ fingerprint, signature }: { fingerprint: string; signature: string }) => { const w = wl.warnings().find((x) => x.fingerprint === fingerprint); if (!w) return text("No warning with that fingerprint here.");
    const v = await verifyOnSolana(w.warning, signature, s.rpcUrl); return text(v.ok ? `Verified: recorded at ${v.blockTime}.` : `Not verified. Memo found: ${v.memo ?? "none"}`); });

await server.connect(new StdioServerTransport());
