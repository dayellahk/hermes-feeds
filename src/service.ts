import * as store from "./db.js";
import { ingest } from "./ingest.js";
import type { Feed } from "./types.js";

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function createFeed(
  url: string,
  title?: string
): Promise<{ feed: Feed; added: number; duplicate: boolean }> {
  const existing = store.findFeedBySourceUrl(url);
  if (existing) return { feed: existing, added: 0, duplicate: true };

  const result = await ingest(url);
  const inserted = store.insertFeed({
    title: title?.trim() || result.title,
    source_url: url,
    kind: result.kind,
    site_url: result.siteUrl,
    description: result.description
  });
  const added = store.upsertItems(inserted.id, result.items);
  store.markFeedFetched(inserted.id, "ok");
  const feed = store.getFeed(inserted.id);
  if (!feed) throw new Error("Feed vanished after insert");
  return { feed, added, duplicate: false };
}

export async function refreshFeed(feedId: string): Promise<{ feed: Feed; added: number }> {
  const feed = store.getFeed(feedId);
  if (!feed) throw new Error(`Feed not found: ${feedId}. Use feeds_list to see available feeds.`);
  try {
    const result = await ingest(feed.source_url);
    const added = store.upsertItems(feed.id, result.items);
    store.markFeedFetched(feed.id, "ok");
    const fresh = store.getFeed(feed.id);
    if (!fresh) throw new Error("Feed vanished during refresh");
    return { feed: fresh, added };
  } catch (err) {
    store.markFeedFetched(feed.id, errMsg(err));
    throw err;
  }
}

export interface RefreshReport {
  feed_id: string;
  title: string;
  added?: number;
  error?: string;
}

export async function refreshAll(): Promise<RefreshReport[]> {
  const reports: RefreshReport[] = [];
  for (const feed of store.listFeeds()) {
    try {
      const r = await refreshFeed(feed.id);
      reports.push({ feed_id: feed.id, title: feed.title, added: r.added });
    } catch (err) {
      reports.push({ feed_id: feed.id, title: feed.title, error: errMsg(err) });
    }
  }
  return reports;
}
