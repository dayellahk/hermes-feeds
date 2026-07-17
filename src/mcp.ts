import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import * as store from "./db.js";
import { requireKey } from "./auth.js";
import { createFeed, errMsg, refreshAll, refreshFeed } from "./service.js";
import type { Feed, FeedWithCounts, Item } from "./types.js";

const VERSION = "0.1.0";

// ---------- response helpers ----------

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function ok(payload: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

function feedView(f: Feed | FeedWithCounts, base: string): Record<string, unknown> {
  return {
    id: f.id,
    title: f.title,
    kind: f.kind, // "rss" = native feed, "webpage" = scraped page
    source_url: f.source_url,
    ...("item_count" in f ? { item_count: f.item_count, unread_count: f.unread_count } : {}),
    include_filter: f.include_filter,
    exclude_filter: f.exclude_filter,
    last_fetched_at: f.last_fetched_at,
    last_status: f.last_status,
    rss_url: `${base}/rss/feed/${f.id}.xml`
  };
}

function itemView(it: Item): Record<string, unknown> {
  return {
    id: it.id,
    feed_id: it.feed_id,
    title: it.title,
    link: it.link,
    author: it.author,
    published_at: it.published_at,
    read: it.read === 1,
    snippet: it.content ? it.content.slice(0, 300) : null
  };
}

// ---------- server ----------

export function buildMcpServer(publicBase: string): McpServer {
  const base = publicBase.replace(/\/$/, "");
  const server = new McpServer({ name: "hermes-feeds-mcp-server", version: VERSION });

  server.registerTool(
    "feeds_list",
    {
      title: "List feeds",
      description:
        "List all configured feeds with item/unread counts, keyword filters, last fetch status and each feed's public RSS URL. " +
        "Use this first to discover feed IDs for the other tools.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async () => {
      const feeds = store.listFeeds();
      return ok({ count: feeds.length, feeds: feeds.map((f) => feedView(f, base)) });
    }
  );

  server.registerTool(
    "feeds_create",
    {
      title: "Create feed from URL",
      description:
        "Create a new feed from any URL. Accepts a direct RSS/Atom feed URL, or an ordinary webpage: " +
        "the server auto-discovers the page's advertised feed, and if none exists it scrapes article-like links off the page " +
        "(rss.app-style). Returns the created feed (including its id and public rss_url) plus how many items were imported. " +
        "If a feed with the same source URL already exists, it is returned with duplicate=true instead of creating a copy.",
      inputSchema: {
        url: z.string().url().describe("The RSS/Atom feed URL or webpage URL to turn into a feed"),
        title: z.string().min(1).max(200).optional().describe("Optional custom title; defaults to the source's own title")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async ({ url, title }) => {
      try {
        const r = await createFeed(url, title);
        return ok({ duplicate: r.duplicate, items_imported: r.added, feed: feedView(r.feed, base) });
      } catch (err) {
        return fail(errMsg(err));
      }
    }
  );

  server.registerTool(
    "feeds_delete",
    {
      title: "Delete feed",
      description: "Permanently delete a feed and all of its stored items. This cannot be undone.",
      inputSchema: { feed_id: z.string().describe("ID of the feed to delete (from feeds_list)") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ feed_id }) => {
      const deleted = store.deleteFeed(feed_id);
      return deleted ? ok({ deleted: true, feed_id }) : fail(`Feed not found: ${feed_id}. Use feeds_list to see available feeds.`);
    }
  );

  server.registerTool(
    "feeds_refresh",
    {
      title: "Refresh feeds",
      description:
        "Fetch new items now. Pass feed_id to refresh one feed, or omit it to refresh every feed. " +
        "Returns how many new items were added per feed. Feeds also auto-refresh on a schedule, " +
        "so call this when you need up-to-the-minute results.",
      inputSchema: { feed_id: z.string().optional().describe("Feed to refresh; omit to refresh all feeds") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ feed_id }) => {
      try {
        if (feed_id) {
          const r = await refreshFeed(feed_id);
          return ok({ refreshed: [{ feed_id: r.feed.id, title: r.feed.title, added: r.added }] });
        }
        return ok({ refreshed: await refreshAll() });
      } catch (err) {
        return fail(errMsg(err));
      }
    }
  );

  server.registerTool(
    "feeds_get_items",
    {
      title: "Get feed items",
      description:
        "Read items (articles) from feeds, newest first, with each feed's include/exclude keyword filters applied. " +
        "Scope with feed_id or bundle_id, or omit both to read across all feeds (the 'wire'). " +
        "Supports full-text query, since-timestamp, unread-only and limit. " +
        "Returns items with id, title, link, published_at, read flag and a content snippet (max 300 chars). " +
        "Follow an item's link yourself if you need the full article body.",
      inputSchema: {
        feed_id: z.string().optional().describe("Limit to one feed"),
        bundle_id: z.string().optional().describe("Limit to one bundle (a saved group of feeds)"),
        query: z.string().optional().describe("Case-insensitive substring match on title/content"),
        since: z.string().optional().describe("ISO 8601 timestamp; only items published/fetched at or after this moment"),
        unread_only: z.boolean().default(false).describe("Only items not yet marked read"),
        limit: z.number().int().min(1).max(200).default(20).describe("Max items to return (default 20)")
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ feed_id, bundle_id, query, since, unread_only, limit }) => {
      const items = store.getItems({ feedId: feed_id, bundleId: bundle_id, query, since, unreadOnly: unread_only, limit });
      return ok({ count: items.length, items: items.map(itemView) });
    }
  );

  server.registerTool(
    "feeds_mark_read",
    {
      title: "Mark items read",
      description:
        "Mark items as read so they stop appearing in unread_only queries. " +
        "Pass item_ids for specific items, feed_id for a whole feed, or neither to mark everything read. " +
        "Useful for 'what's new since I last checked' workflows.",
      inputSchema: {
        item_ids: z.array(z.string()).optional().describe("Specific item IDs to mark read"),
        feed_id: z.string().optional().describe("Mark every item in this feed read")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ item_ids, feed_id }) => {
      const changed = store.markRead({ itemIds: item_ids, feedId: feed_id });
      return ok({ marked_read: changed });
    }
  );

  server.registerTool(
    "feeds_set_filters",
    {
      title: "Set feed keyword filters",
      description:
        "Set include/exclude keyword filters on a feed. Filters are comma-separated keywords matched case-insensitively " +
        "against item title + content. Items must match at least one include keyword (if any are set) and none of the " +
        "exclude keywords. Pass an empty string to clear a filter. Filters apply to feeds_get_items and the public RSS output.",
      inputSchema: {
        feed_id: z.string().describe("Feed to update"),
        include_keywords: z.string().optional().describe("Comma-separated keywords to require, e.g. 'azure, microsoft 365'. Empty string clears."),
        exclude_keywords: z.string().optional().describe("Comma-separated keywords to block, e.g. 'sponsored, webinar'. Empty string clears.")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ feed_id, include_keywords, exclude_keywords }) => {
      const patch: Partial<Pick<Feed, "include_filter" | "exclude_filter">> = {};
      if (include_keywords !== undefined) patch.include_filter = include_keywords.trim() || null;
      if (exclude_keywords !== undefined) patch.exclude_filter = exclude_keywords.trim() || null;
      const feed = store.updateFeed(feed_id, patch);
      return feed ? ok({ feed: feedView(feed, base) }) : fail(`Feed not found: ${feed_id}. Use feeds_list to see available feeds.`);
    }
  );

  server.registerTool(
    "feeds_create_bundle",
    {
      title: "Create bundle",
      description:
        "Group several feeds into a named bundle. A bundle can be read in one call via feeds_get_items(bundle_id=...) " +
        "and is also published as a single merged RSS URL. Good for topics like 'HK tech news' spanning multiple sources.",
      inputSchema: {
        title: z.string().min(1).max(200).describe("Bundle name"),
        feed_ids: z.array(z.string()).min(1).describe("Feed IDs to include (from feeds_list)")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ title, feed_ids }) => {
      const bundle = store.createBundle(title, feed_ids);
      if (bundle.feed_ids.length === 0) {
        store.deleteBundle(bundle.id);
        return fail("None of the provided feed_ids exist. Use feeds_list to see available feeds.");
      }
      return ok({ bundle: { ...bundle, rss_url: `${base}/rss/bundle/${bundle.id}.xml` } });
    }
  );

  server.registerTool(
    "feeds_list_bundles",
    {
      title: "List bundles",
      description: "List all bundles with their member feed IDs and merged RSS URLs.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async () => {
      const bundles = store.listBundles().map((b) => ({ ...b, rss_url: `${base}/rss/bundle/${b.id}.xml` }));
      return ok({ count: bundles.length, bundles });
    }
  );

  server.registerTool(
    "feeds_delete_bundle",
    {
      title: "Delete bundle",
      description: "Delete a bundle. Member feeds and their items are NOT deleted — only the grouping.",
      inputSchema: { bundle_id: z.string().describe("Bundle ID to delete (from feeds_list_bundles)") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ bundle_id }) => {
      const deleted = store.deleteBundle(bundle_id);
      return deleted ? ok({ deleted: true, bundle_id }) : fail(`Bundle not found: ${bundle_id}.`);
    }
  );

  return server;
}

// ---------- Streamable HTTP mount (stateless) ----------

export function mountMcp(app: Express, apiKey: string, publicBase: string): void {
  app.post("/mcp", requireKey(apiKey), async (req: Request, res: Response) => {
    try {
      // Fresh server + transport per request: stateless, no session bookkeeping.
      const server = buildMcpServer(publicBase);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("MCP request error:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null
        });
      }
    }
  });

  const reject = (_req: Request, res: Response): void => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed. This server speaks stateless Streamable HTTP: POST JSON-RPC messages to /mcp."
      },
      id: null
    });
  };
  app.get("/mcp", reject);
  app.delete("/mcp", reject);
}
