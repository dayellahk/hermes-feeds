import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiRouter, publicRouter } from "./api.js";
import { requireKey } from "./auth.js";
import { getApiKey, listFeeds } from "./db.js";
import { mountMcp } from "./mcp.js";
import { refreshAll } from "./service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = parseInt(process.env.PORT || "8484", 10);
const PUBLIC_BASE = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const REFRESH_MINUTES = Math.max(parseInt(process.env.REFRESH_MINUTES || "30", 10) || 30, 1);
const apiKey = getApiKey();

const app = express();
app.use(express.json({ limit: "2mb" }));

// Permissive CORS so agents and remote UIs can reach the API + MCP endpoint.
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-api-key, mcp-session-id, mcp-protocol-version"
  );
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

// Unauthenticated: health check + public RSS output
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "hermes-feeds", version: "0.1.0" });
});
app.use(publicRouter(PUBLIC_BASE));

// Authenticated: REST API for the UI/scripts, and the MCP endpoint for agents
app.use("/api", requireKey(apiKey), apiRouter(PUBLIC_BASE));
mountMcp(app, apiKey, PUBLIC_BASE);

// Web UI
app.use(express.static(path.join(__dirname, "..", "public")));

// Background refresh scheduler
let refreshing = false;
setInterval(() => {
  if (refreshing) return;
  refreshing = true;
  refreshAll()
    .then((reports) => {
      const added = reports.reduce((n, r) => n + (r.added || 0), 0);
      if (added > 0) console.log(`[scheduler] refreshed ${reports.length} feeds, ${added} new items`);
    })
    .catch((err) => console.error("[scheduler] refresh failed:", err))
    .finally(() => {
      refreshing = false;
    });
}, REFRESH_MINUTES * 60_000);

app.listen(PORT, () => {
  console.log(`
  HERMES FEEDS · wire service for agents
  ────────────────────────────────────────────────
  Web UI     ${PUBLIC_BASE}
  MCP        ${PUBLIC_BASE}/mcp   (Streamable HTTP, stateless)
  API key    ${apiKey}
  Feeds      ${listFeeds().length} configured · auto-refresh every ${REFRESH_MINUTES} min
  ────────────────────────────────────────────────
  Paste the API key into the web UI (Connect tab) and into your
  agent's MCP config as:  Authorization: Bearer <key>
`);
});
