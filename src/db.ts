import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import type { Bundle, Feed, FeedWithCounts, GetItemsParams, IngestItem, Item } from "./types.js";

const DATA_DIR = process.env.DATA_DIR || "./data";
mkdirSync(DATA_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, "hermes-feeds.db"));
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feeds (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source_url TEXT NOT NULL,
  kind TEXT NOT NULL,
  site_url TEXT,
  description TEXT,
  include_filter TEXT,
  exclude_filter TEXT,
  created_at TEXT NOT NULL,
  last_fetched_at TEXT,
  last_status TEXT
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  link TEXT NOT NULL,
  content TEXT,
  author TEXT,
  published_at TEXT,
  fetched_at TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  UNIQUE(feed_id, guid)
);
CREATE INDEX IF NOT EXISTS idx_items_feed ON items(feed_id);
CREATE INDEX IF NOT EXISTS idx_items_time ON items(published_at, fetched_at);
CREATE TABLE IF NOT EXISTS bundles (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bundle_feeds (
  bundle_id TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
  feed_id TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  PRIMARY KEY (bundle_id, feed_id)
);
`);
db.pragma("foreign_keys = ON");

const now = (): string => new Date().toISOString();

// ---------- API key ----------

export function getApiKey(): string {
  const fromEnv = process.env.HERMES_FEEDS_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const row = db.prepare("SELECT value FROM meta WHERE key='api_key'").get() as { value: string } | undefined;
  if (row) return row.value;
  const key = "hf_" + crypto.randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO meta (key, value) VALUES ('api_key', ?)").run(key);
  return key;
}

// ---------- Feeds ----------

export function listFeeds(): FeedWithCounts[] {
  return db
    .prepare(
      `SELECT f.*,
        (SELECT COUNT(*) FROM items i WHERE i.feed_id = f.id) AS item_count,
        (SELECT COUNT(*) FROM items i WHERE i.feed_id = f.id AND i.read = 0) AS unread_count
       FROM feeds f ORDER BY f.created_at DESC`
    )
    .all() as FeedWithCounts[];
}

export function getFeed(id: string): Feed | undefined {
  return db.prepare("SELECT * FROM feeds WHERE id = ?").get(id) as Feed | undefined;
}

export function insertFeed(
  data: Pick<Feed, "title" | "source_url" | "kind" | "site_url" | "description">
): Feed {
  const feed: Feed = {
    id: crypto.randomUUID(),
    title: data.title,
    source_url: data.source_url,
    kind: data.kind,
    site_url: data.site_url,
    description: data.description,
    include_filter: null,
    exclude_filter: null,
    created_at: now(),
    last_fetched_at: null,
    last_status: null
  };
  db.prepare(
    `INSERT INTO feeds (id, title, source_url, kind, site_url, description, include_filter, exclude_filter, created_at)
     VALUES (@id, @title, @source_url, @kind, @site_url, @description, @include_filter, @exclude_filter, @created_at)`
  ).run(feed);
  return feed;
}

export function findFeedBySourceUrl(sourceUrl: string): Feed | undefined {
  return db.prepare("SELECT * FROM feeds WHERE source_url = ?").get(sourceUrl) as Feed | undefined;
}

export function updateFeed(
  id: string,
  patch: Partial<Pick<Feed, "title" | "include_filter" | "exclude_filter">>
): Feed | undefined {
  const feed = getFeed(id);
  if (!feed) return undefined;
  const merged = { ...feed, ...patch };
  db.prepare(
    "UPDATE feeds SET title=@title, include_filter=@include_filter, exclude_filter=@exclude_filter WHERE id=@id"
  ).run(merged);
  return merged;
}

export function markFeedFetched(id: string, status: string): void {
  db.prepare("UPDATE feeds SET last_fetched_at = ?, last_status = ? WHERE id = ?").run(now(), status, id);
}

export function deleteFeed(id: string): boolean {
  return db.prepare("DELETE FROM feeds WHERE id = ?").run(id).changes > 0;
}

// ---------- Items ----------

export function upsertItems(feedId: string, items: IngestItem[]): number {
  const stmt = db.prepare(
    `INSERT INTO items (id, feed_id, guid, title, link, content, author, published_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(feed_id, guid) DO NOTHING`
  );
  let added = 0;
  const run = db.transaction((rows: IngestItem[]) => {
    for (const it of rows) {
      const res = stmt.run(
        crypto.randomUUID(),
        feedId,
        it.guid,
        it.title,
        it.link,
        it.content,
        it.author,
        it.publishedAt,
        now()
      );
      added += res.changes;
    }
  });
  run(items);
  return added;
}

function keywords(csv: string | null): string[] {
  return (csv || "")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

/** Apply a feed's include/exclude keyword filters to an item. */
export function passesFilters(item: Item, feed: Feed): boolean {
  const haystack = `${item.title} ${item.content || ""}`.toLowerCase();
  const inc = keywords(feed.include_filter);
  const exc = keywords(feed.exclude_filter);
  if (inc.length > 0 && !inc.some((k) => haystack.includes(k))) return false;
  if (exc.some((k) => haystack.includes(k))) return false;
  return true;
}

export function getItems(params: GetItemsParams): Item[] {
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 200);
  const where: string[] = [];
  const args: unknown[] = [];

  let feedScope: string[] | null = null;
  if (params.feedId) feedScope = [params.feedId];
  if (params.bundleId) {
    const rows = db.prepare("SELECT feed_id FROM bundle_feeds WHERE bundle_id = ?").all(params.bundleId) as {
      feed_id: string;
    }[];
    feedScope = rows.map((r) => r.feed_id);
    if (feedScope.length === 0) return [];
  }
  if (feedScope) {
    where.push(`feed_id IN (${feedScope.map(() => "?").join(",")})`);
    args.push(...feedScope);
  }
  if (params.query) {
    where.push("(title LIKE ? OR content LIKE ?)");
    const like = `%${params.query}%`;
    args.push(like, like);
  }
  if (params.since) {
    where.push("COALESCE(published_at, fetched_at) >= ?");
    args.push(params.since);
  }
  if (params.unreadOnly) where.push("read = 0");

  const sql = `SELECT * FROM items ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?`;
  // Over-fetch so per-feed keyword filters don't starve the result set.
  args.push(limit * 3);
  const rows = db.prepare(sql).all(...args) as Item[];

  const feedCache = new Map<string, Feed | undefined>();
  const filtered = rows.filter((item) => {
    if (!feedCache.has(item.feed_id)) feedCache.set(item.feed_id, getFeed(item.feed_id));
    const feed = feedCache.get(item.feed_id);
    return feed ? passesFilters(item, feed) : false;
  });
  return filtered.slice(0, limit);
}

export function markRead(opts: { itemIds?: string[]; feedId?: string }): number {
  if (opts.itemIds && opts.itemIds.length > 0) {
    const sql = `UPDATE items SET read = 1 WHERE id IN (${opts.itemIds.map(() => "?").join(",")})`;
    return db.prepare(sql).run(...opts.itemIds).changes;
  }
  if (opts.feedId) {
    return db.prepare("UPDATE items SET read = 1 WHERE feed_id = ?").run(opts.feedId).changes;
  }
  return db.prepare("UPDATE items SET read = 1 WHERE read = 0").run().changes;
}

// ---------- Bundles ----------

export function listBundles(): Bundle[] {
  const bundles = db.prepare("SELECT * FROM bundles ORDER BY created_at DESC").all() as Omit<Bundle, "feed_ids">[];
  return bundles.map((b) => ({
    ...b,
    feed_ids: (
      db.prepare("SELECT feed_id FROM bundle_feeds WHERE bundle_id = ?").all(b.id) as { feed_id: string }[]
    ).map((r) => r.feed_id)
  }));
}

export function getBundle(id: string): Bundle | undefined {
  return listBundles().find((b) => b.id === id);
}

export function createBundle(title: string, feedIds: string[]): Bundle {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO bundles (id, title, created_at) VALUES (?, ?, ?)").run(id, title, now());
  const link = db.prepare("INSERT OR IGNORE INTO bundle_feeds (bundle_id, feed_id) VALUES (?, ?)");
  for (const fid of feedIds) if (getFeed(fid)) link.run(id, fid);
  const bundle = getBundle(id);
  if (!bundle) throw new Error("Failed to create bundle");
  return bundle;
}

export function deleteBundle(id: string): boolean {
  return db.prepare("DELETE FROM bundles WHERE id = ?").run(id).changes > 0;
}
