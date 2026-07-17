/**
 * stdio transport entry point.
 *
 * For local MCP clients (Hermes Agent, Claude Desktop, etc.) that spawn servers
 * as subprocesses instead of connecting over HTTP:
 *
 *   npm run mcp:stdio
 *
 * Shares the same SQLite database as the web server, so feeds added in the UI
 * are visible here and vice versa. Note: stdio mode does not run the
 * auto-refresh scheduler — keep the web server running for that, or call
 * feeds_refresh from the agent.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildMcpServer } from "./mcp.js";

const port = process.env.PORT || "8484";
const publicBase = process.env.PUBLIC_URL || `http://localhost:${port}`;

const server = buildMcpServer(publicBase);
const transport = new StdioServerTransport();
await server.connect(transport);
console.error("hermes-feeds MCP server running on stdio");
