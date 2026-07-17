import { Router, type Request, type RequestHandler, type Response } from "express";
import * as store from "./db.js";
import { buildRssXml } from "./rss-out.js";
import { createFeed, errMsg, refreshAll, refreshFeed } from "./service.js";

const VERSION = "0.1.0";

/** Express 4 doesn't catch async rejections — wrap every async handler. */
function wrap(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res) => {
    fn(req, res).catch((err) => {
      if (!res.headersSent) res.status(400).json({ error: errMsg(err) });
    });
  };
}

// ---------- authenticated /api routes ----------

export function apiRouter(publicBase: string): Router {
  const base = publicBase.replace(/\/$/, "");
  const r = Router();

  const withRss = <T extends { id: string }>(f: T) => ({ ...f, rss_url: `${base}/rss/feed/${f.id}.xml` });

  r.get("/meta", (_req, res) => {
    res.json({ service: "hermes-feeds", version: VERSION, base_url: base, mcp_url: `${base}/mcp` });
  });

  r.get("/feeds", (_req, res) => {
    res.json({ feeds: store.listFeeds().map(withRss) });
  });

  r.post(
    "/feeds",
    wrap(async (req, res) => {
      const { url, title } = (req.body ?? {}) as { url?: string; title?: string };
      if (!url) {
        res.status(400).json({ error: "Body must include 'url'" });
        return;
      }
      const result = await createFeed(url, title);
      res.status(result.duplicate ? 200 : 201).json({
        duplicate: result.duplicate,
        items_imported: result.added,
        feed: withRss(result.feed)
      });
    })
  );

  r.patch("/feeds/:id", (req, res) => {
    const { title, include_filter, exclude_filter } = (req.body ?? {}) as {
      title?: string;
      include_filter?: string | null;
      exclude_filter?: string | null;
    };
    const patch: Record<string, string | null> = {};
    if (title !== undefined) patch.title = title;
    if (include_filter !== undefined) patch.include_filter = (include_filter || "").trim() || null;
    if (exclude_filter !== undefined) patch.exclude_filter = (exclude_filter || "").trim() || null;
    const feed = store.updateFeed(req.params.id, patch);
    if (!feed) {
      res.status(404).json({ error: "Feed not found" });
      return;
    }
    res.json({ feed: withRss(feed) });
  });

  r.post(
    "/feeds/:id/refresh",
    wrap(async (req, res) => {
      const result = await refreshFeed(req.params.id);
      res.json({ added: result.added, feed: withRss(result.feed) });
    })
  );

  r.post(
    "/feeds/refresh-all",
    wrap(async (_req, res) => {
      res.json({ refreshed: await refreshAll() });
    })
  );

  r.delete("/feeds/:id", (req, res) => {
    if (!store.deleteFeed(req.params.id)) {
      res.status(404).json({ error: "Feed not found" });
      return;
    }
    res.json({ deleted: true });
  });

  r.get("/items", (req, res) => {
    const q = req.query;
    const items = store.getItems({
      feedId: typeof q.feed_id === "string" ? q.feed_id : undefined,
      bundleId: typeof q.bundle_id === "string" ? q.bundle_id : undefined,
      query: typeof q.q === "string" ? q.q : undefined,
      since: typeof q.since === "string" ? q.since : undefined,
      unreadOnly: q.unread === "1" || q.unread === "true",
      limit: typeof q.limit === "string" ? parseInt(q.limit, 10) || 20 : 20
    });
    res.json({ count: items.length, items });
  });

  r.post("/items/mark-read", (req, res) => {
    const { item_ids, feed_id } = (req.body ?? {}) as { item_ids?: string[]; feed_id?: string };
    res.json({ marked_read: store.markRead({ itemIds: item_ids, feedId: feed_id }) });
  });

  r.get("/bundles", (_req, res) => {
    res.json({
      bundles: store.listBundles().map((b) => ({ ...b, rss_url: `${base}/rss/bundle/${b.id}.xml` }))
    });
  });

  r.post("/bundles", (req, res) => {
    const { title, feed_ids } = (req.body ?? {}) as { title?: string; feed_ids?: string[] };
    if (!title || !Array.isArray(feed_ids) || feed_ids.length === 0) {
      res.status(400).json({ error: "Body must include 'title' and a non-empty 'feed_ids' array" });
      return;
    }
    const bundle = store.createBundle(title, feed_ids);
    if (bundle.feed_ids.length === 0) {
      store.deleteBundle(bundle.id);
      res.status(400).json({ error: "None of the provided feed_ids exist" });
      return;
    }
    res.status(201).json({ bundle: { ...bundle, rss_url: `${base}/rss/bundle/${bundle.id}.xml` } });
  });

  r.delete("/bundles/:id", (req, res) => {
    if (!store.deleteBundle(req.params.id)) {
      res.status(404).json({ error: "Bundle not found" });
      return;
    }
    res.json({ deleted: true });
  });

  return r;
}

// ---------- unauthenticated public routes (RSS output) ----------

export function publicRouter(publicBase: string): Router {
  const base = publicBase.replace(/\/$/, "");
  const r = Router();

  r.get("/rss/feed/:id.xml", (req, res) => {
    const feed = store.getFeed(req.params.id);
    if (!feed) {
      res.status(404).type("text/plain").send("Feed not found");
      return;
    }
    const items = store.getItems({ feedId: feed.id, limit: 50 });
    const xml = buildRssXml({
      title: feed.title,
      link: feed.site_url || feed.source_url,
      description: feed.description || `Feed generated by hermes-feeds from ${feed.source_url}`,
      selfUrl: `${base}/rss/feed/${feed.id}.xml`,
      items
    });
    res.type("application/rss+xml").send(xml);
  });

  r.get("/rss/bundle/:id.xml", (req, res) => {
    const bundle = store.getBundle(req.params.id);
    if (!bundle) {
      res.status(404).type("text/plain").send("Bundle not found");
      return;
    }
    const items = store.getItems({ bundleId: bundle.id, limit: 50 });
    const xml = buildRssXml({
      title: bundle.title,
      link: base,
      description: `Bundle of ${bundle.feed_ids.length} feeds, merged by hermes-feeds`,
      selfUrl: `${base}/rss/bundle/${bundle.id}.xml`,
      items
    });
    res.type("application/rss+xml").send(xml);
  });

  return r;
}
