// GET /pc20-dev — PODCASTING 2.0 OPEN SOURCE / PUBLIC SOFTWARE UPDATES (the
// project is "Dev News" to the agents): the five latest updates to each app in
// public Podcasting 2.0 software, each dated, from open repositories and a
// closed app's public changelog.
//
// Reed, 2026-12-12, later the same day: no weeks. "Drop the weeklies... just
// the 5 latest updates from each app in the list, with each update has a date
// on it, and that's it." The old week addresses (/pc20-dev/<anything>)
// redirect here.
//
// Reed, 2026-12-12: unlisted ("for now"), at onlyboosts.social/pc20-dev, and
// "set it up and kind of forget about it". The report is written by another
// agent, pc20-dev (/home/reed/pc20-dev), which owns the content; this site
// owns the page. docs/pc20-dev.md has the arrangement.
//
// ⚠️ A NEW REPORT NEEDS NO DEPLOY. pc20-dev pushes JSON to its own public
// GitHub repository (ReedBTC/pc20-updates) and this Function renders whatever
// is there, so new updates never need a push to main (which needs Reed's go
// every time). Only the page's code deploys. Reed moved it off
// relay.mynostr.app on 2026-12-12: that host may be taken down.
//
//   SOURCE/latest.json           the one file; the shape is sanitizeReport's
//
// THE LOOK (Reed, 2026-12-12, two rounds of pc20-dev's mockup): the site's nav
// and footer, and in the middle of the page a dark block in Small Group
// Scoop's manner (their fonts, colours, shapes and lines, none of their
// banners), styled entirely under `.pc20` in assets/css/pc20-dev.css. Top to
// bottom: the name, The Apps (a small tile each, "See more" in a <details>;
// a project with `apps` gets a tile per app and still one update card), then
// Recent Updates: a card per app, newest first, each update with its date.
//
// ⚠️ EVERYTHING IN THE JSON IS UNTRUSTED TEXT. It summarises commit messages
// from third parties' repositories, so it is treated as a stranger's input:
// plain text only (no HTML, no Markdown; esc() on every field), https only.
// An update links only to FORGE_HOSTS, or for a closed app with a public
// changelog (kind "changelog") to the hosts of that app's own links; any other
// link renders its label as plain text. An accent is a #rrggbb or nothing.
// Every list and string has a cap (CAPS); anything over it is cut, never a
// failed page.
//
// ⚠️ GITHUB SERVES EVERY FILE AS text/plain, so the body is parsed as JSON
// whatever its type. A miss is a 404 and nothing else; a 200 that does not
// parse is a failure, which keeps the last good copy rather than dropping it.
//
// CACHING: each JSON file is kept in the edge cache (caches.default) and is
// fresh for FRESH_MS; GitHub's own cache adds up to five minutes, so a push
// shows within about twenty.
// Past that, the kept copy is served at once and refreshed behind the response;
// if the host is down, the last good copy keeps serving for STALE_SECS. A host
// that is down with nothing kept is a 503, never cached.
//
// noindex on the response (a Function's response never gets `_headers`) and in
// the shell; the page is in no sitemap, nav or footer. It is not private: the
// page and the JSON are public to anyone with the address.
import { headOf, assetGet } from "../_shared/head.js";
import { PAGE_HEADERS, withPageHeaders } from "../_shared/page-headers.js";

export const SOURCE = "https://raw.githubusercontent.com/ReedBTC/pc20-updates/main/";
export const FORGE_HOSTS = new Set(["github.com", "gitlab.com", "codeberg.org"]);
export const CAPS = Object.freeze({
  name: 80, tagline: 140, blurb: 600, intro: 1000, highlight: 400, label: 60, title: 60,
  projects: 100, apps: 5, maintainers: 10, updates: 10, links: 20, appLinks: 10,
});
export const MAX_REPORT_BYTES = 512 * 1024;
const FRESH_MS = 15 * 60 * 1000;
const STALE_SECS = 30 * 86400;
const TIMEOUT_MS = 5000;
const SCHEMA = 2;

const OPEN = "<!--OB:PC20-->";
const CLOSE = "<!--/OB:PC20-->";
/* pc20-dev's mockup palette, for a project whose JSON names no accent. */
const PALETTE = ["#3cc8e8", "#f0a24a", "#6fa8ff", "#ff6b8a", "#b48cff", "#4fd1a5", "#f2c94c"];

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ── Sanitizing ─────────────────────────────────────────────────────────────

const ID_RE = /^\d{4}-\d{2}-\d{2}$/;
const NPUB_RE = /^npub1[02-9ac-hj-np-z]{58}$/;
/** A show's podcast:guid, the key of its page here at /show/<guid>. */
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A real calendar date in YYYY-MM-DD, or null. */
export function dateId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** Plain text: control characters and runs of space collapsed, cut to `cap`
 *  characters (not UTF-16 units) with an ellipsis. */
export function cleanText(v, cap) {
  if (typeof v !== "string") return "";
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  return chars.length > cap ? chars.slice(0, cap - 1).join("").trimEnd() + "…" : s;
}

/** An https URL with no credentials and no port, or null. */
export function httpsUrl(v) {
  if (typeof v !== "string" || v.length > 2048) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || u.port || !u.hostname) return null;
    return u;
  } catch { return null; }
}

/** An https URL on one of the forges, or null. */
export function forgeUrl(v) {
  const u = httpsUrl(v);
  return u && FORGE_HOSTS.has(u.hostname) ? u : null;
}

const list = (v, cap) => (Array.isArray(v) ? v.slice(0, cap) : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const hostLabel = (u) => u.hostname.replace(/^www\./, "");

/** An app's own links: https anywhere (its site, a TestFlight beta). Without
 *  a `links` array, the older `site` and `repo` stand in. */
function appLinks(p) {
  const out = [];
  const seen = new Set();
  const add = (url, label) => {
    if (!url || seen.has(url.href) || out.length >= CAPS.appLinks) return;
    seen.add(url.href);
    out.push({ url: url.href, host: url.hostname, label: cleanText(label, CAPS.label) || hostLabel(url) });
  };
  if (Array.isArray(p.links)) {
    for (const l0 of list(p.links, CAPS.appLinks)) {
      const l = obj(l0);
      if (l) add(httpsUrl(l.url), l.label);
    }
  } else {
    const site = httpsUrl(p.site);
    const repo = forgeUrl(p.repo);
    if (!(site && repo && site.href === repo.href)) add(site, null);
    add(repo, "Source");
  }
  return out;
}

/**
 * The report as this page will draw it, or { error }. Anything malformed in a
 * project, a maintainer or a link is dropped or shown as plain text; only a
 * file that is not a report at all is an error.
 */
export function sanitizeReport(raw) {
  const r = obj(raw);
  if (!r) return { error: "not a report" };
  if (r.schema !== SCHEMA) return { error: `schema ${String(r.schema).slice(0, 12)}` };
  const projects = [];
  for (const p0 of list(r.projects, CAPS.projects)) {
    const p = obj(p0);
    const name = p && cleanText(p.name, CAPS.name);
    if (!name) continue;
    const links = appLinks(p);
    // Two apps from one codebase (BoostMeBitch and BoostMeBuddy): a tile
    // each in The Apps, one card in the updates. The accent falls back to
    // the project's when drawn; the maintainers are the project's.
    const apps = [];
    for (const a0 of list(p.apps, CAPS.apps)) {
      const a = obj(a0);
      const aname = a && cleanText(a.name, CAPS.name);
      if (!aname) continue;
      apps.push({
        name: aname,
        key: typeof a.id === "string" && PROJECT_ID_RE.test(a.id) ? a.id : null,
        accent: typeof a.accent === "string" && ACCENT_RE.test(a.accent) ? a.accent.toLowerCase() : null,
        tagline: cleanText(a.tagline, CAPS.tagline),
        blurb: cleanText(a.blurb, CAPS.blurb),
        links: appLinks(a),
      });
    }
    // A closed app's public changelog is on its own site, so its updates
    // may link there; an open project's go to the forges only.
    const changelog = p.kind === "changelog";
    const ownHosts = new Set([...links, ...apps.flatMap((a) => a.links)].map((l) => l.host));
    const highlightUrl = (v) => {
      const u = httpsUrl(v);
      return u && (FORGE_HOSTS.has(u.hostname) || (changelog && ownHosts.has(u.hostname))) ? u.href : null;
    };
    const maintainers = [];
    for (const m0 of list(p.maintainers, CAPS.maintainers)) {
      const m = obj(m0);
      if (!m) continue;
      const npub = typeof m.npub === "string" && NPUB_RE.test(m.npub) ? m.npub : null;
      const mname = cleanText(m.name, CAPS.name);
      if (!mname && !npub) continue;
      maintainers.push({
        name: mname || `${npub.slice(0, 12)}…`,
        npub,
        profile: forgeUrl(m.github)?.href || null,
        show: typeof m.show === "string" && GUID_RE.test(m.show.toLowerCase()) ? m.show.toLowerCase() : null,
        picture: httpsUrl(m.picture)?.href || null,
      });
    }
    const updates = [];
    for (const h0 of list(p.updates, CAPS.updates)) {
      const h = obj(h0);
      const text = h && cleanText(h.text, CAPS.highlight);
      if (!text) continue;
      const hl = [];
      for (const l0 of list(h.links, CAPS.links)) {
        const l = obj(l0);
        if (!l) continue;
        const url = highlightUrl(l.url);
        const label = cleanText(l.label, CAPS.label) || (url ? "link" : "");
        if (label) hl.push({ label, url });
      }
      updates.push({ date: dateId(h.date), text, links: hl });
    }
    projects.push({
      name,
      key: typeof p.id === "string" && PROJECT_ID_RE.test(p.id) ? p.id : null,
      accent: typeof p.accent === "string" && ACCENT_RE.test(p.accent) ? p.accent.toLowerCase() : null,
      changelog,
      tagline: cleanText(p.tagline, CAPS.tagline),
      blurb: cleanText(p.blurb, CAPS.blurb),
      links: links.map(({ url, label }) => ({ url, label })),
      apps: apps.map((a) => ({ ...a, links: a.links.map(({ url, label }) => ({ url, label })) })),
      lastActivity: dateId(p.last_activity),
      maintainers,
      updates,
    });
  }
  return {
    report: {
      title: cleanText(r.title, CAPS.title) || "Recent Updates",
      updated: dateId(r.updated_at),
      intro: cleanText(r.intro, CAPS.intro),
      projects,
    },
  };
}

// ── Rendering ──────────────────────────────────────────────────────────────

/* en-US in UTC, pinned: the same words on every edge. */
const part = (id, opts) => new Date(`${id}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
const mon = (id) => part(id, { month: "short" });
const dayOf = (id) => Number(id.slice(8, 10));
const longDate = (id) => part(id, { month: "long", day: "numeric", year: "numeric" });
const shortDate = (id) => `${mon(id)} ${dayOf(id)}`;

const slug = (x) => x.key || x.name.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";

/** Unique section keys: the project's own `id` where it gave one, else
 *  one from its name. */
export function projectKeys(projects) {
  return tileKeys(projects).map((t) => t[0]);
}

/** Every tile's key, per project, unique across the page. A project with
 *  `apps` has a tile per app: the first takes the project's key, so an update
 *  card's link lands on it, and the rest their own id or name
 *  (`#p-boostmebuddy`). A project without `apps` has one. */
export function tileKeys(projects) {
  const used = new Set();
  const take = (base) => {
    let s = base;
    for (let i = 2; used.has(s); i++) s = `${base}-${i}`;
    used.add(s);
    return s;
  };
  return projects.map((p) => {
    const keys = [take(slug(p))];
    for (const a of (p.apps || []).slice(1)) keys.push(take(slug(a)));
    return keys;
  });
}

/** The project's accent, or one from the palette that stays the same for
 *  that name on every build. */
export function accentOf(p) {
  if (p.accent) return p.accent;
  let h = 0;
  for (const c of p.name) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const initial = (name) => (Array.from(String(name).replace(/[^\p{L}\p{N}]/gu, ""))[0] || "?").toUpperCase();

/* The picture sits over the initial: one that fails to load (alt="") draws
   nothing, and the initial shows through, with no script. The name links to
   the member's page here; without an npub, the page here of a show they host;
   without either, their forge profile. */
function personHtml(m) {
  const face = `<span class="av" aria-hidden="true">${esc(initial(m.name))}${
    m.picture ? `<img src="${esc(m.picture)}" alt="" width="24" height="24" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}</span>`;
  const local = m.npub ? `/booster/${m.npub}` : m.show ? `/show/${m.show}` : null;
  const href = local || m.profile;
  return `<span class="person">${face}${href ? `<a href="${esc(href)}"${local ? "" : ` rel="noopener"`}>${esc(m.name)}</a>` : esc(m.name)}</span>`;
}

function tileHtml(t, key, accent, maintainers) {
  const lead = t.tagline || t.blurb;
  const links = t.links.map((l) => `<a href="${esc(l.url)}" rel="noopener">${esc(l.label)}</a>`).join("");
  const more = [
    t.tagline && t.blurb ? `<p>${esc(t.blurb)}</p>` : "",
    links ? `<div class="links">${links}</div>` : "",
    maintainers.length ? `<div class="who">Maintained by ${maintainers.map(personHtml).join(" ")}</div>` : "",
  ].join("");
  return `<div class="proj" id="p-${esc(key)}" style="--a:${accent}"><h3>${esc(t.name)}</h3>${
    lead ? `<p>${esc(lead)}</p>` : ""}${more ? `<details><summary>See more</summary>${more}</details>` : ""}</div>`;
}

function appsHtml(report, tiles) {
  if (!report.projects.length) return "";
  const html = report.projects.map((p, i) => (p.apps?.length
    ? p.apps.map((a, j) => tileHtml(a, tiles[i][j], a.accent || accentOf(p), p.maintainers)).join("")
    : tileHtml(p, tiles[i][0], accentOf(p), p.maintainers))).join("");
  return `<section aria-labelledby="pc20-apps"><h2 class="label" id="pc20-apps">The Apps</h2><div class="grid">${html}</div></section>`;
}

/** The order of the update cards (Reed, 2026-12-12: "in order of most recently
 *  updated"): newest last_activity first; a tie keeps the report's order, and
 *  a project with no date follows the dated ones, also in the report's order.
 *  The Apps keep the report's order. */
export function cardOrder(projects) {
  return projects
    .map((p, i) => ({ i, at: p.lastActivity || "" }))
    .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at < b.at ? 1 : -1))
    .map((x) => x.i);
}

/* One update: its date, the text, the links behind it. */
function updateHtml(u) {
  const when = u.date ? `<time datetime="${esc(u.date)}">${esc(shortDate(u.date))}</time>` : "";
  return `<li>${when}${esc(u.text)}${u.links.map((l) => (l.url
    ? `<a class="sha" href="${esc(l.url)}" rel="noopener">${esc(l.label)}</a>`
    : `<span class="sha">${esc(l.label)}</span>`)).join("")}</li>`;
}

/* A card per app, newest first. An app with no updates still has its card. */
function updatesHtml(report, keys) {
  const cards = cardOrder(report.projects).map((i) => {
    const p = report.projects[i];
    const when = p.lastActivity ? `<small>last update ${esc(longDate(p.lastActivity))}</small>` : "";
    const body = p.updates.length
      ? `<ul class="hl">${p.updates.map(updateHtml).join("")}</ul>`
      : `<p class="quiet">No public updates found yet.</p>`;
    return `<article class="card" style="--a:${accentOf(p)}"><h3><a href="#p-${esc(keys[i])}">${esc(p.name)}</a>${when}</h3>${body}</article>`;
  });
  const none = !cards.length ? `<p class="quiet">No apps are listed yet.</p>` : "";
  const updated = report.updated ? `<span class="upd">Last updated ${esc(longDate(report.updated))}</span>` : "";
  return `<section aria-labelledby="pc20-updates"><h2 class="label" id="pc20-updates">${esc(report.title)}${updated}</h2>${
    report.intro ? `<p class="intro">${esc(report.intro)}</p>` : ""}${cards.join("")}${none}</section>`;
}

const MARK = `<h1 class="mark">Podcasting 2<b>.</b>0 Open Source / Public Software Updates</h1>`;
const FOOT = `<p class="foot">The five latest updates to each app, from public repositories and public changelogs. Each update links to its source.</p>`;

/** The dark block for the report. */
export function reportHtml(report) {
  const tiles = tileKeys(report.projects);
  return `<div class="pc20">${MARK}${appsHtml(report, tiles)}${updatesHtml(report, tiles.map((t) => t[0]))}${FOOT}</div>`;
}

/** The dark block with no report to show. */
export function messageHtml(line) {
  return `<div class="pc20">${MARK}<p class="msg">${esc(line)}</p>${FOOT}</div>`;
}

const DESC = "The five latest updates to each app in open source and public Podcasting 2.0 software, each linked to its source.";

/** The shell's head: the description names the apps. */
export function withHead(html, report) {
  const names = report.projects.map((p) => p.name).join(", ");
  const desc = names ? cleanText(`The latest updates to ${names}, from public repositories and public changelogs.`, 300) : DESC;
  // ⚠️ A FUNCTION AS EVERY REPLACEMENT: a string expands $& and friends, and
  // the text is a stranger's (the search XSS of 2026-12-10).
  return html
    .replace(/<meta name="description" content="[^"]*" \/>/, () => `<meta name="description" content="${esc(desc)}" />`)
    .replace(/<meta property="og:description" content="[^"]*" \/>/, () => `<meta property="og:description" content="${esc(desc)}" />`);
}

// ── Fetching ───────────────────────────────────────────────────────────────

/** Reads a body up to `max` bytes; null past it. */
async function readCapped(resp, max) {
  const cl = Number(resp.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > max) return null;
  const reader = resp.body?.getReader?.();
  if (!reader) {
    const t = await resp.text();
    return t.length > max ? null : t;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch {} return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

/**
 * One JSON file from the source: { data } when it is there, { missing } when
 * the host says it is not (a 404), { failed } when the host could not be
 * asked or sent something unreadable.
 */
export async function fetchSource(env, request, path, max, source = SOURCE) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    // A source that is a path is this deployment's own files (a preview's
    // sample, local dev); otherwise the repository.
    const resp = source.startsWith("/")
      ? await env.ASSETS.fetch(assetGet(request, source + path))
      : await fetch(source + path, { headers: { Accept: "application/json", "User-Agent": "OnlyBoosts-PC20/1.0" }, signal: ctrl.signal });
    if (resp.status === 404) return { missing: true };
    if (!resp.ok) return { failed: `status ${resp.status}` };
    // No content-type check: GitHub says text/plain for every file.
    const text = await readCapped(resp, max);
    if (text === null) return { failed: "too large" };
    try { return { data: JSON.parse(text) }; } catch { return { failed: "malformed JSON" }; }
  } catch (e) {
    return { failed: e?.name === "AbortError" ? "timed out" : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

const edgeCache = () => (typeof caches !== "undefined" ? caches.default : null);

/**
 * fetchSource behind the edge cache. A fresh copy is served as kept; a stale
 * one is served at once and refreshed behind the response; a failed refresh
 * keeps the old copy. A miss is not kept, so an upload shows on the next read.
 *
 * A source that is this deployment's own files is keyed by the deployment
 * too: those files change only with a deploy, and a preview swapping its
 * sample served the last deploy's copy for fifteen minutes (2026-12-12).
 */
export async function cachedSource(ctx, path, max, source = SOURCE) {
  const { env, request, waitUntil } = ctx;
  const cache = edgeCache();
  const deploy = source.startsWith("/") ? `&d=${encodeURIComponent(env.CF_PAGES_COMMIT_SHA || "")}` : "";
  const key = new Request(new URL(`/__pc20-dev-data/${path}?src=${encodeURIComponent(source)}${deploy}`, request.url).toString(), { method: "GET" });
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  const refresh = async () => {
    const got = await fetchSource(env, request, path, max, source);
    if (got.data !== undefined && cache) {
      const keep = new Response(JSON.stringify(got.data), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${STALE_SECS}`, "X-PC20-Fetched": String(Date.now()) },
      });
      await cache.put(key, keep).catch(() => {});
    }
    if (got.missing && hit && cache) await cache.delete(key).catch(() => {});
    return got;
  };
  if (hit) {
    const data = await hit.json().catch(() => undefined);
    if (data !== undefined) {
      if (Date.now() - Number(hit.headers.get("X-PC20-Fetched") || 0) >= FRESH_MS) {
        const p = refresh().catch(() => {});
        if (waitUntil) waitUntil(p);
      }
      return { data };
    }
  }
  return refresh();
}

// ── The page ───────────────────────────────────────────────────────────────

function fill(html, block) {
  const s = html.indexOf(OPEN);
  const e = html.indexOf(CLOSE);
  return s !== -1 && e > s ? html.slice(0, s) + block + html.slice(e + CLOSE.length) : html;
}

function page(html, status, cache) {
  return new Response(html, {
    status,
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache, "X-Robots-Tag": "noindex" },
  });
}

export async function onRequestGet(context) {
  const { request, env, params } = context;
  const segs = Array.isArray(params?.path) ? params.path : params?.path ? [String(params.path)] : [];
  // /pc20-dev/ and /pc20-dev are the same page. Anything past it was a week's
  // address before 2026-12-12 and goes to the one page now.
  if (segs.filter(Boolean).length) {
    return new Response(null, { status: 301, headers: { ...PAGE_HEADERS, Location: "/pc20-dev", "Cache-Control": "public, max-age=3600", "X-Robots-Tag": "noindex" } });
  }
  const DOWN = "The updates could not be loaded just now. Try again in a few minutes.";

  const shell = await env.ASSETS.fetch(assetGet(request, "/pc20-dev"));
  if (shell.status >= 300 && shell.status < 400) {
    console.error("[pc20-dev] asset server redirected the shell to", shell.headers.get("location"));
    return new Response("This page is temporarily unavailable.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!shell.ok) return withPageHeaders(shell);
  const html = await shell.text();
  const say = (line, status, cache) => page(fill(html, messageHtml(line)), status, cache);

  const got = await cachedSource(context, "latest.json", MAX_REPORT_BYTES);
  if (got.missing) return say("No updates have been published yet.", 200, "public, max-age=60");
  if (got.data === undefined) {
    console.error("[pc20-dev] latest.json", got.failed);
    return say(DOWN, 503, "no-store");
  }
  const clean = sanitizeReport(got.data);
  if (!clean.report) {
    console.error("[pc20-dev] latest.json", clean.error);
    return say("The updates could not be shown.", 503, "no-store");
  }
  return page(withHead(fill(html, reportHtml(clean.report)), clean.report), 200, "public, max-age=300");
}

export const onRequestHead = headOf(onRequestGet);
