# Hermes Feeds ⚚

**A wire service for AI agents.** Self-hosted, rss.app-style feed engine: turn any URL into a feed, bundle and filter sources, then let your agents read the wire over **MCP** — with a web UI for humans.

Built to pair with [Hermes Agent](https://github.com/NousResearch/hermes-agent) (or Claude, or any MCP client).

## What it does

- **Any URL → feed.** Paste a native RSS/Atom URL, or an ordinary webpage. Hermes Feeds auto-discovers the page's advertised feed; if there isn't one, it heuristically scrapes article-like links into a feed (the rss.app trick).
- **MCP server for agents.** 10 tools over Streamable HTTP (`/mcp`) or stdio: list/create/delete/refresh feeds, read items with search + since + unread filters, mark read, keyword filters, bundles.
- **Web UI for you.** A dispatch-desk dashboard ("the wire") to add sources, skim items, tune filters, and grab connection snippets.
- **RSS back out.** Every feed and bundle is also republished as a clean RSS URL — usable by n8n, Slack, any RSS reader.
- **Zero-ops storage.** Single SQLite file. Background auto-refresh on a schedule.

## Quickstart

Requires Node 18.17+.

```bash
git clone https://github.com/YOUR_USERNAME/hermes-feeds.git
cd hermes-feeds
npm install
npm start
```

On boot the console prints your **API key** and endpoints:

```
Web UI     http://localhost:8484
MCP        http://localhost:8484/mcp   (Streamable HTTP, stateless)
API key    hf_xxxxxxxxxxxxxxxx
```

Open the web UI, paste the key (Connect tab), add your first URL.

Configuration lives in environment variables (see `.env.example`): `PORT`, `HERMES_FEEDS_API_KEY`, `REFRESH_MINUTES`, `DATA_DIR`, and `PUBLIC_URL` (set this when hosting behind a domain so RSS URLs and snippets are correct).

## Connecting an agent over MCP

### Remote (Streamable HTTP) — recommended

Point any MCP client at `http://YOUR_HOST:8484/mcp` with the API key as a bearer token:

```json
{
  "mcpServers": {
    "hermes-feeds": {
      "url": "http://localhost:8484/mcp",
      "headers": { "Authorization": "Bearer YOUR_API_KEY" }
    }
  }
}
```

For **Hermes Agent**, add the server through its MCP configuration (see the Hermes Agent docs for where MCP servers are registered on your install) using the URL + header above. For **claude.ai / Claude Desktop**, add it as a custom connector with the same URL.

### Local (stdio)

For clients that spawn MCP servers as subprocesses on the same machine:

```json
{
  "mcpServers": {
    "hermes-feeds": {
      "command": "npm",
      "args": ["run", "--silent", "mcp:stdio"],
      "cwd": "/path/to/hermes-feeds"
    }
  }
}
```

stdio mode shares the same SQLite database as the web server. It does not run the auto-refresh scheduler, so keep the web server running (or have the agent call `feeds_refresh`).

### Smoke test

```bash
curl -s http://localhost:8484/mcp \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## MCP tools

| Tool | What it does |
| --- | --- |
| `feeds_list` | List feeds with counts, filters, status, RSS URLs |
| `feeds_create` | Create a feed from any URL (RSS or webpage) |
| `feeds_delete` | Delete a feed and its items |
| `feeds_refresh` | Fetch new items now (one feed or all) |
| `feeds_get_items` | Read items — scope by feed/bundle, search, since, unread, limit |
| `feeds_mark_read` | Mark items/feeds/everything read |
| `feeds_set_filters` | Set include/exclude keyword filters on a feed |
| `feeds_create_bundle` | Group feeds into a named bundle |
| `feeds_list_bundles` | List bundles |
| `feeds_delete_bundle` | Delete a bundle (feeds are kept) |

Typical agent loop: `feeds_get_items(unread_only=true)` → summarise/act → `feeds_mark_read(item_ids=[...])`.

## REST API

Same capabilities as MCP, for the UI and scripts. Auth: `Authorization: Bearer <key>` or `x-api-key`.

| Method + path | Purpose |
| --- | --- |
| `GET /api/health` | Health check (no auth) |
| `GET /api/meta` | Base URL, MCP URL, version |
| `GET /api/feeds` · `POST /api/feeds` | List / create (`{url, title?}`) |
| `PATCH /api/feeds/:id` | Update title / filters |
| `POST /api/feeds/:id/refresh` · `POST /api/feeds/refresh-all` | Refresh |
| `DELETE /api/feeds/:id` | Delete |
| `GET /api/items` | Query: `feed_id`, `bundle_id`, `q`, `since`, `unread`, `limit` |
| `POST /api/items/mark-read` | `{item_ids?}` or `{feed_id?}` or `{}` for all |
| `GET/POST/DELETE /api/bundles[/:id]` | Bundles |

**Public (no auth):** `GET /rss/feed/:id.xml` and `GET /rss/bundle/:id.xml` — regenerated RSS output. IDs are unguessable UUIDs; treat the URLs as secret-ish.

## Deploying

Any box that runs Node works (a small VPS, or the same Mac that runs Hermes Agent):

```bash
HERMES_FEEDS_API_KEY=your-strong-key PUBLIC_URL=https://feeds.example.com PORT=8484 npm start
```

Put a reverse proxy (Caddy/nginx/Cloudflare Tunnel) in front for TLS. `npm run build` + `npm run start:built` if you prefer compiled JS. Data persists in `DATA_DIR` (default `./data`).

## Pushing this to your GitHub

```bash
cd hermes-feeds
git init && git add -A && git commit -m "Hermes Feeds v0.1 — wire service for agents"

# with GitHub CLI:
gh repo create hermes-feeds --private --source=. --push

# or manually: create an empty repo on github.com, then
git remote add origin https://github.com/YOUR_USERNAME/hermes-feeds.git
git branch -M main && git push -u origin main
```

## Roadmap ideas

- Per-source scrape selectors (CSS overrides for stubborn pages)
- Social sources (YouTube channels work today via native RSS; X/Instagram need API keys)
- Webhooks / n8n push on new items
- AI enrichment pass (summaries, tags) via a local Hermes model

## License

MIT
