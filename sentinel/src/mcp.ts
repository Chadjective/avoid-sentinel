/**
 * AVOID Sentinel as an MCP server (stdio), so Claude or another assistant can
 * call it as a tool. Every answer carries the receipts of the data behind it.
 * The same tools are hosted at POST /mcp on the website, with limits (see mcpTools.ts).
 *
 *   npm run mcp
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Watchlist } from "./watchlist.js";
import { clients, settings } from "./settings.js";
import { SnapshotStore } from "./compare.js";
import { Outcomes } from "./outcomes.js";
import { registerTools } from "./mcpTools.js";

const s = settings();
const { cg, avoid, thresholds, repeatWinners } = clients();
const server = new McpServer({ name: "avoid-sentinel", version: "0.2.0" });
registerTools(server, { cg, avoid, thresholds, repeatWinners, wl: new Watchlist(s.dataDir), snapshots: new SnapshotStore(s.dataDir), outcomes: new Outcomes(cg), avoidSiteUrl: s.avoidSiteUrl, rpcUrl: s.rpcUrl }, { mode: "local" });
await server.connect(new StdioServerTransport());
