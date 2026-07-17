export type FeedKind = "rss" | "webpage";

export interface Feed {
  id: string;
  title: string;
  source_url: string;
  kind: FeedKind;
  site_url: string | null;
  description: string | null;
  include_filter: string | null; // comma-separated keywords; item must match at least one
  exclude_filter: string | null; // comma-separated keywords; item must match none
  created_at: string;
  last_fetched_at: string | null;
  last_status: string | null; // "ok" | error message
}

export interface FeedWithCounts extends Feed {
  item_count: number;
  unread_count: number;
}

export interface Item {
  id: string;
  feed_id: string;
  guid: string;
  title: string;
  link: string;
  content: string | null;
  author: string | null;
  published_at: string | null;
  fetched_at: string;
  read: 0 | 1;
}

export interface Bundle {
  id: string;
  title: string;
  created_at: string;
  feed_ids: string[];
}

export interface IngestItem {
  guid: string;
  title: string;
  link: string;
  content: string | null;
  author: string | null;
  publishedAt: string | null;
}

export interface IngestResult {
  kind: FeedKind;
  title: string;
  siteUrl: string | null;
  description: string | null;
  items: IngestItem[];
}

export interface GetItemsParams {
  feedId?: string;
  bundleId?: string;
  query?: string;
  since?: string;
  unreadOnly?: boolean;
  limit?: number;
}
