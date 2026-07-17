/* Hermes Feeds UI — no framework, no build step. */
(() => {
  "use strict";

  const $ = (sel, el = document) => el.querySelector(sel);
  const view = $("#view");
  const state = {
    key: localStorage.getItem("hf_key") || "",
    meta: null,
    feeds: []
  };

  // ---------- helpers ----------

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function toast(msg, isError = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("error", isError);
    t.classList.remove("hidden");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.add("hidden"), 3200);
  }

  async function api(path, opts = {}) {
    const res = await fetch("/api" + path, {
      ...opts,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + state.key,
        ...(opts.headers || {})
      }
    });
    if (res.status === 401) {
      showGate(true);
      throw new Error("Unauthorized");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }

  function fmtTime(iso) {
    if (!iso) return "——:——";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "——:——";
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const pad = (n) => String(n).padStart(2, "0");
    return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getMonth() + 1)}·${pad(d.getDate())}`;
  }

  function relTime(iso) {
    if (!iso) return "never";
    const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return Math.floor(s / 86400) + "d ago";
  }

  function host(url) {
    try { return new URL(url).host; } catch { return url; }
  }

  function copy(text) {
    navigator.clipboard?.writeText(text).then(
      () => toast("Copied"),
      () => toast("Copy failed — select it manually", true)
    );
  }

  function setStatus(mode, text) {
    const dot = $("#signal");
    dot.className = "signal " + (mode || "");
    $("#status-text").textContent = text;
  }

  // ---------- gate ----------

  function showGate(withError = false) {
    $("#gate").classList.remove("hidden");
    $("#gate-error").classList.toggle("hidden", !withError);
    setStatus("down", "no signal");
    $("#gate-input").focus();
  }

  async function tryConnect() {
    try {
      state.meta = await api("/meta");
      $("#gate").classList.add("hidden");
      setStatus("live", "signal live · " + host(state.meta.base_url));
      render();
    } catch (err) {
      if (err.message !== "Unauthorized") {
        setStatus("down", "server unreachable");
        toast("Cannot reach the server: " + err.message, true);
      }
    }
  }

  $("#gate-save").addEventListener("click", () => {
    state.key = $("#gate-input").value.trim();
    localStorage.setItem("hf_key", state.key);
    tryConnect();
  });
  $("#gate-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#gate-save").click();
  });

  // ---------- shared renderers ----------

  function itemRow(it, feedTitle) {
    const metaBits = [feedTitle, it.author].filter(Boolean).map(esc).join(" · ");
    return `
      <div class="row ${it.read ? "read" : "unread"}">
        <span class="dot" aria-hidden="true"></span>
        <time>${fmtTime(it.published_at || it.fetched_at)}</time>
        <div class="row-main">
          <div class="headline"><a href="${esc(it.link)}" target="_blank" rel="noopener">${esc(it.title)}</a></div>
          ${metaBits ? `<div class="row-meta">${metaBits}</div>` : ""}
          ${it.content ? `<p class="snippet">${esc(it.content)}</p>` : ""}
        </div>
        ${it.read ? "" : `<button class="btn ghost mono" data-mark="${esc(it.id)}" title="Mark read">✓</button>`}
      </div>`;
  }

  function itemsBlock(items) {
    if (!items.length) {
      return `<div class="empty"><span class="mono">NOTHING ON THE WIRE</span>No items match. Add a feed or loosen the filters.</div>`;
    }
    const feedTitles = Object.fromEntries(state.feeds.map((f) => [f.id, f.title]));
    return `<div class="rows">${items.map((it) => itemRow(it, feedTitles[it.feed_id] || "")).join("")}</div>`;
  }

  function bindMarkButtons(reload) {
    view.querySelectorAll("[data-mark]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api("/items/mark-read", { method: "POST", body: JSON.stringify({ item_ids: [btn.dataset.mark] }) });
          reload();
        } catch (err) { toast(err.message, true); }
      });
    });
  }

  async function loadFeeds() {
    state.feeds = (await api("/feeds")).feeds;
  }

  // ---------- views ----------

  async function renderWire(params) {
    await loadFeeds();
    const q = params.get("q") || "";
    const unread = params.get("unread") === "1";
    const scope = { bundle_id: params.get("bundle") || "" };
    const bundle = scope.bundle_id ? (await api("/bundles")).bundles.find((b) => b.id === scope.bundle_id) : null;

    const qs = new URLSearchParams({ limit: "60" });
    if (q) qs.set("q", q);
    if (unread) qs.set("unread", "1");
    if (scope.bundle_id) qs.set("bundle_id", scope.bundle_id);
    const { items } = await api("/items?" + qs.toString());

    view.innerHTML = `
      <div class="view-head">
        <h2>${bundle ? esc(bundle.title) : "The wire"}</h2>
        <div class="sub mono muted">${items.length} items · ${state.feeds.length} sources</div>
      </div>
      <div class="controls panel">
        <input type="search" id="wire-q" placeholder="Search the wire…" value="${esc(q)}" style="flex:1; min-width:160px">
        <label class="check"><input type="checkbox" id="wire-unread" ${unread ? "checked" : ""}> Unread only</label>
        <button class="btn" id="wire-refresh">Refresh feeds</button>
        <button class="btn" id="wire-markall">Mark all read</button>
      </div>
      ${itemsBlock(items)}`;

    const apply = () => {
      const p = new URLSearchParams();
      const qv = $("#wire-q").value.trim();
      if (qv) p.set("q", qv);
      if ($("#wire-unread").checked) p.set("unread", "1");
      if (scope.bundle_id) p.set("bundle", scope.bundle_id);
      location.hash = "#/wire" + (p.toString() ? "?" + p.toString() : "");
    };
    $("#wire-q").addEventListener("keydown", (e) => { if (e.key === "Enter") apply(); });
    $("#wire-unread").addEventListener("change", apply);
    $("#wire-refresh").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        const r = await api("/feeds/refresh-all", { method: "POST" });
        const added = r.refreshed.reduce((n, x) => n + (x.added || 0), 0);
        toast(added + " new items");
        render();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });
    $("#wire-markall").addEventListener("click", async () => {
      try {
        const body = scope.bundle_id ? {} : {}; // bundle-scoped mark-all not supported; marks everything
        await api("/items/mark-read", { method: "POST", body: JSON.stringify(body) });
        render();
      } catch (err) { toast(err.message, true); }
    });
    bindMarkButtons(render);
  }

  async function renderFeeds() {
    await loadFeeds();
    const cards = state.feeds
      .map((f) => {
        const statusBadge =
          f.last_status === "ok"
            ? `<span class="badge ok">OK</span>`
            : f.last_status
              ? `<span class="badge err" title="${esc(f.last_status)}">ERROR</span>`
              : "";
        return `
        <div class="card">
          <div class="title"><a href="#/feed/${esc(f.id)}">${esc(f.title)}</a></div>
          <div class="meta">
            <span class="badge ${f.kind === "rss" ? "rss" : ""}">${f.kind === "rss" ? "RSS" : "SCRAPED"}</span>
            ${statusBadge}
            <span>${esc(host(f.source_url))}</span>
          </div>
          <div class="meta mono">
            <span><span class="count">${f.unread_count}</span> unread / ${f.item_count}</span>
            <span>fetched ${relTime(f.last_fetched_at)}</span>
          </div>
          <div class="actions">
            <button class="btn ghost mono" data-open="${esc(f.id)}">OPEN</button>
            <button class="btn ghost mono" data-refresh="${esc(f.id)}">REFRESH</button>
            <button class="btn ghost mono" data-copy="${esc(f.rss_url)}">RSS URL</button>
            <button class="btn ghost mono danger" data-del="${esc(f.id)}">DELETE</button>
          </div>
        </div>`;
      })
      .join("");

    view.innerHTML = `
      <div class="view-head">
        <h2>Sources</h2>
        <div class="sub mono muted">${state.feeds.length} feeds</div>
      </div>
      <div class="panel">
        <h3>Add a source</h3>
        <p class="muted" style="font-size:13px; margin:4px 0 0">Paste any URL — a native RSS/Atom feed, or an ordinary page. Hermes auto-discovers the feed, or scrapes the page into one.</p>
        <div class="field-row">
          <input type="text" id="add-url" class="mono" placeholder="https://…">
          <button class="btn primary" id="add-btn">Add feed</button>
        </div>
      </div>
      ${state.feeds.length ? `<div class="card-grid">${cards}</div>` : `<div class="empty"><span class="mono">NO SOURCES YET</span>Add your first URL above — try a news site, a blog, or a status page.</div>`}`;

    $("#add-btn").addEventListener("click", async (e) => {
      const url = $("#add-url").value.trim();
      if (!url) return;
      e.target.disabled = true;
      e.target.textContent = "Adding…";
      try {
        const r = await api("/feeds", { method: "POST", body: JSON.stringify({ url }) });
        toast(r.duplicate ? "Already on the wire" : `Added · ${r.items_imported} items imported`);
        render();
      } catch (err) {
        toast(err.message, true);
        e.target.disabled = false;
        e.target.textContent = "Add feed";
      }
    });
    $("#add-url").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#add-btn").click(); });

    view.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => (location.hash = "#/feed/" + b.dataset.open)));
    view.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => copy(b.dataset.copy)));
    view.querySelectorAll("[data-refresh]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const r = await api(`/feeds/${b.dataset.refresh}/refresh`, { method: "POST" });
          toast(r.added + " new items");
          render();
        } catch (err) { toast(err.message, true); b.disabled = false; }
      })
    );
    view.querySelectorAll("[data-del]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!confirm("Delete this feed and all its items?")) return;
        try {
          await api("/feeds/" + b.dataset.del, { method: "DELETE" });
          toast("Feed deleted");
          render();
        } catch (err) { toast(err.message, true); }
      })
    );
  }

  async function renderFeedDetail(id) {
    await loadFeeds();
    const feed = state.feeds.find((f) => f.id === id);
    if (!feed) { view.innerHTML = `<div class="empty">Feed not found.</div>`; return; }
    const { items } = await api(`/items?feed_id=${encodeURIComponent(id)}&limit=100`);

    view.innerHTML = `
      <div class="view-head">
        <div>
          <div class="eyebrow mono"><a href="#/feeds">← SOURCES</a></div>
          <h2>${esc(feed.title)}</h2>
          <div class="sub mono muted">${esc(feed.source_url)}</div>
        </div>
        <div class="controls">
          <button class="btn" id="fd-refresh">Refresh</button>
          <button class="btn" id="fd-markall">Mark all read</button>
        </div>
      </div>
      <div class="panel">
        <h3>Keyword filters</h3>
        <p class="muted" style="font-size:13px; margin:4px 0 0">Comma-separated. Items must match an include keyword (if set) and none of the excludes. Applies to the UI, MCP and the public RSS output.</p>
        <div class="field-row">
          <input type="text" id="f-include" class="mono" placeholder="include: azure, copilot" value="${esc(feed.include_filter || "")}">
          <input type="text" id="f-exclude" class="mono" placeholder="exclude: sponsored" value="${esc(feed.exclude_filter || "")}">
          <button class="btn" id="f-save">Save</button>
        </div>
        <div class="kv" style="margin-top:12px">
          <span class="k">RSS OUT</span>
          <span class="v"><a href="${esc(feed.rss_url)}" target="_blank" rel="noopener">${esc(feed.rss_url)}</a></span>
          <button class="btn ghost mono" id="f-copy">COPY</button>
        </div>
      </div>
      ${itemsBlock(items)}`;

    $("#f-save").addEventListener("click", async () => {
      try {
        await api("/feeds/" + id, {
          method: "PATCH",
          body: JSON.stringify({ include_filter: $("#f-include").value, exclude_filter: $("#f-exclude").value })
        });
        toast("Filters saved");
        render();
      } catch (err) { toast(err.message, true); }
    });
    $("#f-copy").addEventListener("click", () => copy(feed.rss_url));
    $("#fd-refresh").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        const r = await api(`/feeds/${id}/refresh`, { method: "POST" });
        toast(r.added + " new items");
        render();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });
    $("#fd-markall").addEventListener("click", async () => {
      try {
        await api("/items/mark-read", { method: "POST", body: JSON.stringify({ feed_id: id }) });
        render();
      } catch (err) { toast(err.message, true); }
    });
    bindMarkButtons(render);
  }

  async function renderBundles() {
    await loadFeeds();
    const { bundles } = await api("/bundles");
    const feedTitles = Object.fromEntries(state.feeds.map((f) => [f.id, f.title]));

    const checkboxes = state.feeds
      .map((f) => `<label class="check"><input type="checkbox" class="b-feed" value="${esc(f.id)}"> ${esc(f.title)}</label>`)
      .join("<br>");

    const cards = bundles
      .map(
        (b) => `
      <div class="card">
        <div class="title">${esc(b.title)}</div>
        <div class="meta mono">${b.feed_ids.length} feeds · ${b.feed_ids.map((id) => esc(feedTitles[id] || "?")).join(", ")}</div>
        <div class="actions">
          <button class="btn ghost mono" data-view="${esc(b.id)}">VIEW WIRE</button>
          <button class="btn ghost mono" data-copy="${esc(b.rss_url)}">RSS URL</button>
          <button class="btn ghost mono danger" data-del="${esc(b.id)}">DELETE</button>
        </div>
      </div>`
      )
      .join("");

    view.innerHTML = `
      <div class="view-head">
        <h2>Bundles</h2>
        <div class="sub mono muted">${bundles.length} bundles</div>
      </div>
      <div class="panel">
        <h3>New bundle</h3>
        <p class="muted" style="font-size:13px; margin:4px 0 8px">Merge several sources into one wire — readable in a single MCP call and published as one RSS URL.</p>
        <div class="field-row"><input type="text" id="b-title" placeholder="Bundle name, e.g. HK tech news"></div>
        <div style="margin-top:10px; line-height:2">${checkboxes || '<span class="muted">Add some feeds first.</span>'}</div>
        <div class="field-row"><button class="btn primary" id="b-create">Create bundle</button></div>
      </div>
      ${bundles.length ? `<div class="card-grid">${cards}</div>` : ""}`;

    $("#b-create").addEventListener("click", async () => {
      const title = $("#b-title").value.trim();
      const feed_ids = [...view.querySelectorAll(".b-feed:checked")].map((c) => c.value);
      if (!title || feed_ids.length === 0) { toast("Give the bundle a name and pick at least one feed", true); return; }
      try {
        await api("/bundles", { method: "POST", body: JSON.stringify({ title, feed_ids }) });
        toast("Bundle created");
        render();
      } catch (err) { toast(err.message, true); }
    });
    view.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => (location.hash = "#/wire?bundle=" + b.dataset.view)));
    view.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => copy(b.dataset.copy)));
    view.querySelectorAll("[data-del]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!confirm("Delete this bundle? (Feeds are kept.)")) return;
        try {
          await api("/bundles/" + b.dataset.del, { method: "DELETE" });
          render();
        } catch (err) { toast(err.message, true); }
      })
    );
  }

  async function renderConnect() {
    const meta = state.meta || (await api("/meta"));
    const mcpUrl = meta.mcp_url;
    const masked = state.key ? state.key.slice(0, 5) + "…" + state.key.slice(-4) : "(not set)";

    const httpConfig = JSON.stringify(
      { mcpServers: { "hermes-feeds": { url: mcpUrl, headers: { Authorization: "Bearer YOUR_API_KEY" } } } },
      null, 2
    );
    const stdioConfig = JSON.stringify(
      { mcpServers: { "hermes-feeds": { command: "npm", args: ["run", "--silent", "mcp:stdio"], cwd: "/path/to/hermes-feeds" } } },
      null, 2
    );
    const curl = [
      `curl -s ${mcpUrl} \\`,
      `  -H "Authorization: Bearer YOUR_API_KEY" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "Accept: application/json, text/event-stream" \\`,
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`
    ].join("\n");

    view.innerHTML = `
      <div class="view-head"><h2>Connect an agent</h2></div>
      <div class="panel">
        <h3>Endpoint</h3>
        <div class="kv"><span class="k">MCP</span><span class="v">${esc(mcpUrl)}</span><button class="btn ghost mono" data-copy="${esc(mcpUrl)}">COPY</button></div>
        <div class="kv"><span class="k">TRANSPORT</span><span class="v">Streamable HTTP · stateless · Authorization: Bearer &lt;key&gt;</span></div>
        <div class="kv"><span class="k">API KEY</span><span class="v" id="key-display">${esc(masked)}</span>
          <button class="btn ghost mono" id="key-reveal">REVEAL</button>
          <button class="btn ghost mono" data-copy="${esc(state.key)}">COPY</button>
        </div>
      </div>
      <div class="panel">
        <h3>Hermes Agent / any remote MCP client</h3>
        <p class="muted" style="font-size:13px; margin:4px 0 0">Add to your agent's MCP config (remote server over Streamable HTTP):</p>
        <pre class="code">${esc(httpConfig)}</pre>
      </div>
      <div class="panel">
        <h3>Local stdio (same machine)</h3>
        <p class="muted" style="font-size:13px; margin:4px 0 0">For clients that spawn MCP servers as subprocesses. Shares the same database as this UI:</p>
        <pre class="code">${esc(stdioConfig)}</pre>
      </div>
      <div class="panel">
        <h3>Smoke test</h3>
        <pre class="code">${esc(curl)}</pre>
      </div>`;

    $("#key-reveal").addEventListener("click", () => {
      $("#key-display").textContent = state.key;
    });
    view.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => copy(b.dataset.copy)));
  }

  // ---------- router ----------

  function route() {
    const raw = location.hash.replace(/^#\/?/, "") || "wire";
    const [pathPart, queryPart] = raw.split("?");
    const segs = pathPart.split("/").filter(Boolean);
    return { view: segs[0] || "wire", id: segs[1] || null, params: new URLSearchParams(queryPart || "") };
  }

  async function render() {
    const r = route();
    document.querySelectorAll("#tabs a").forEach((a) => {
      const tab = a.dataset.tab;
      a.classList.toggle("active", tab === r.view || (tab === "feeds" && r.view === "feed"));
    });
    try {
      if (r.view === "feeds") await renderFeeds();
      else if (r.view === "feed" && r.id) await renderFeedDetail(r.id);
      else if (r.view === "bundles") await renderBundles();
      else if (r.view === "connect") await renderConnect();
      else await renderWire(r.params);
    } catch (err) {
      if (err.message !== "Unauthorized") {
        view.innerHTML = `<div class="empty"><span class="mono">TRANSMISSION ERROR</span>${esc(err.message)}</div>`;
      }
    }
  }

  window.addEventListener("hashchange", render);

  // ---------- boot ----------

  if (!state.key) showGate(false);
  else tryConnect();
})();
