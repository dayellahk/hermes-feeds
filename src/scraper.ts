import type { CheerioAPI } from "cheerio";
import crypto from "node:crypto";
import type { IngestItem } from "./types.js";

const MAX_ITEMS = 25;

/** Selectors tried in priority order to find article-like links on an arbitrary page. */
const CANDIDATE_SELECTORS = [
  "article a[href]",
  "h1 a[href], h2 a[href], h3 a[href]",
  "[class*='post'] a[href]",
  "[class*='article'] a[href]",
  "[class*='entry'] a[href]",
  "[class*='story'] a[href]",
  "[class*='item'] a[href]",
  "[class*='card'] a[href]",
  "main a[href]"
];

const SKIP_ANCESTORS = "nav, footer, header, aside";

function shortHash(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex").slice(0, 24);
}

/**
 * Heuristically extract feed items from an arbitrary HTML page.
 * Used when a URL has no native RSS/Atom feed — this is what makes
 * "turn any webpage into a feed" work.
 */
export function scrapePage($: CheerioAPI, baseUrl: string): IngestItem[] {
  const seen = new Set<string>();
  const items: IngestItem[] = [];

  for (const selector of CANDIDATE_SELECTORS) {
    if (items.length >= MAX_ITEMS) break;

    $(selector).each((_i, el) => {
      if (items.length >= MAX_ITEMS) return false;
      const a = $(el);

      // Skip links living inside chrome (menus, footers, sidebars)
      if (a.parents(SKIP_ANCESTORS).length > 0) return;

      const href = a.attr("href");
      if (!href) return;
      const lower = href.toLowerCase();
      if (lower.startsWith("#") || lower.startsWith("javascript:") || lower.startsWith("mailto:")) return;

      let abs: URL;
      try {
        abs = new URL(href, baseUrl);
      } catch {
        return;
      }
      if (abs.protocol !== "http:" && abs.protocol !== "https:") return;
      abs.hash = "";
      const link = abs.toString();
      if (seen.has(link)) return;

      // Card layouts often wrap date/category/title inside one <a>. Prefer a
      // heading; failing that, the longest child text block is usually the title.
      const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
      const heading = a.find("h1, h2, h3, h4").first();
      let title = heading.length ? clean(heading.text()) : "";
      if (!title) {
        const kids = a.children().toArray();
        if (kids.length >= 2) {
          for (const k of kids) {
            const t = clean($(k).text());
            if (t.length > title.length) title = t;
          }
        }
      }
      if (!title) title = clean(a.text());
      // Strip a leading "Jul 9, 2026" / "9 Jul 2026" style date if one leaked in.
      title = title.replace(/^([A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}|\d{1,2} [A-Z][a-z]{2,8}\.? \d{4})\s*/, "").trim();
      // Too short = probably "Read more" / nav noise. Too long = probably a paragraph.
      if (title.length < 12 || title.length > 300) return;

      // Look at the surrounding container for a date and a description
      let container = a.closest("article, li");
      if (container.length === 0) container = a.parent();

      let publishedAt: string | null = null;
      const datetime = container.find("time[datetime]").first().attr("datetime");
      if (datetime) {
        const d = new Date(datetime);
        if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
      }

      let content: string | null = null;
      const p = container.find("p").first().text().replace(/\s+/g, " ").trim();
      if (p && p !== title) content = p.slice(0, 400);

      seen.add(link);
      items.push({ guid: shortHash(link), title, link, content, author: null, publishedAt });
      return;
    });
  }

  return items.slice(0, MAX_ITEMS);
}
