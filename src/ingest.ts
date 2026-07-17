import Parser from "rss-parser";
import * as cheerio from "cheerio";
import crypto from "node:crypto";
import { scrapePage } from "./scraper.js";
import type { IngestItem, IngestResult } from "./types.js";

const parser = new Parser();
const UA = "HermesFeeds/0.1 (self-hosted feed engine for AI agents)";
const FETCH_TIMEOUT_MS = 20_000;

function shortHash(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex").slice(0, 24);
}

async function fetchText(url: string): Promise<{ text: string; contentType: string; finalUrl: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "application/rss+xml, application/atom+xml, application/xml, text/html;q=0.9, */*;q=0.8"
      },
      redirect: "follow",
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`Fetch failed: HTTP ${res.status} for ${url}`);
    const text = await res.text();
    return { text, contentType: res.headers.get("content-type") || "", finalUrl: res.url || url };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Fetch timed out after ${FETCH_TIMEOUT_MS / 1000}s for ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function looksLikeXmlFeed(contentType: string, text: string): boolean {
  if (/xml/i.test(contentType) && !/html/i.test(contentType)) return true;
  const head = text.slice(0, 1000).trimStart().toLowerCase();
  return head.startsWith("<?xml") || head.startsWith("<rss") || head.startsWith("<feed");
}

async function parseAsFeed(xml: string, sourceUrl: string): Promise<IngestResult> {
  const feed = await parser.parseString(xml);
  const items: IngestItem[] = (feed.items || []).slice(0, 100).map((it) => {
    const link = it.link || sourceUrl;
    const guid = it.guid || it.link || shortHash(`${it.title || ""}|${it.isoDate || it.pubDate || ""}`);

    let publishedAt: string | null = null;
    const rawDate = it.isoDate || it.pubDate;
    if (rawDate) {
      const d = new Date(rawDate);
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
    }

    const content = (it.contentSnippet || it.content || "").toString().trim();
    return {
      guid,
      title: (it.title || "(untitled)").trim(),
      link,
      content: content ? content.slice(0, 2000) : null,
      author: it.creator || null,
      publishedAt
    };
  });

  return {
    kind: "rss",
    title: feed.title?.trim() || sourceUrl,
    siteUrl: feed.link || null,
    description: feed.description?.trim() || null,
    items
  };
}

/**
 * Turn any URL into feed data.
 *
 * Detection order:
 *  1. The URL itself is an RSS/Atom feed  -> parse it.
 *  2. The page advertises a feed via <link rel="alternate"> -> follow and parse it.
 *  3. Neither -> heuristically scrape article-like links off the page.
 */
export async function ingest(url: string): Promise<IngestResult> {
  const { text, contentType, finalUrl } = await fetchText(url);

  if (looksLikeXmlFeed(contentType, text)) {
    try {
      return await parseAsFeed(text, finalUrl);
    } catch {
      // Not actually parseable as a feed — fall through to HTML handling.
    }
  }

  const $ = cheerio.load(text);

  // RSS/Atom autodiscovery
  const altHref = $('link[rel="alternate"]')
    .filter((_i, el) => /(rss|atom)\+xml/i.test($(el).attr("type") || ""))
    .first()
    .attr("href");
  if (altHref) {
    try {
      const feedUrl = new URL(altHref, finalUrl).toString();
      const discovered = await fetchText(feedUrl);
      if (looksLikeXmlFeed(discovered.contentType, discovered.text)) {
        const parsed = await parseAsFeed(discovered.text, discovered.finalUrl);
        if (parsed.items.length > 0) {
          return { ...parsed, siteUrl: parsed.siteUrl || finalUrl };
        }
      }
    } catch {
      // Autodiscovered feed unreachable/broken — fall back to scraping.
    }
  }

  // No native feed: scrape the page.
  const title =
    $('meta[property="og:site_name"]').attr("content")?.trim() ||
    $("title").first().text().trim() ||
    finalUrl;
  const description =
    $('meta[name="description"]').attr("content")?.trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    null;

  const items = scrapePage($, finalUrl);
  if (items.length === 0) {
    throw new Error(
      `Could not build a feed from ${url}: no native RSS/Atom feed found and no article-like links detected on the page.`
    );
  }
  return { kind: "webpage", title, siteUrl: finalUrl, description, items };
}
