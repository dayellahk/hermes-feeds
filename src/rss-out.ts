import type { Item } from "./types.js";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildRssXml(opts: {
  title: string;
  link: string;
  description: string;
  selfUrl: string;
  items: Item[];
}): string {
  const rows = opts.items
    .map((it) => {
      const parts = [
        `      <title>${esc(it.title)}</title>`,
        `      <link>${esc(it.link)}</link>`,
        `      <guid isPermaLink="false">${esc(it.guid)}</guid>`
      ];
      if (it.published_at) parts.push(`      <pubDate>${new Date(it.published_at).toUTCString()}</pubDate>`);
      if (it.author) parts.push(`      <dc:creator>${esc(it.author)}</dc:creator>`);
      if (it.content) parts.push(`      <description>${esc(it.content)}</description>`);
      return `    <item>\n${parts.join("\n")}\n    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${esc(opts.title)}</title>
    <link>${esc(opts.link)}</link>
    <description>${esc(opts.description)}</description>
    <atom:link href="${esc(opts.selfUrl)}" rel="self" type="application/rss+xml"/>
    <generator>hermes-feeds</generator>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${rows}
  </channel>
</rss>
`;
}
