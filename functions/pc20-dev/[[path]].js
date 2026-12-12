// GET /pc20-dev and /pc20-dev/<id> — PODCASTING 2.0 DEV NEWS, a weekly report
// on what changed in public Podcasting 2.0 app repositories.
//
// Reed, 2026-12-12: unlisted ("for now"), at onlyboosts.social/pc20-dev, and
// "set it up and kind of forget about it". The report is written by another
// agent, pc20-dev (/home/reed/pc20-dev), which owns the content; this site
// owns the page. docs/pc20-dev.md has the arrangement.
//
// ⚠️ A NEW REPORT NEEDS NO DEPLOY. pc20-dev uploads JSON to SOURCE each week and
// this Function renders whatever is there, so a weekly report never needs a
// push to main (which needs Reed's go every time). Only the page's code deploys.
//
//   SOURCE/index.json            { schema, latest, reports: [{ id, period_from, period_to, projects, updates?, active_projects? }] }
//   SOURCE/reports/<id>.json     one week; the shape is sanitizeReport's
//
// ⚠️ THE PAGE IS ITS OWN DOCUMENT, NOT A SHELL OF THE SITE'S (Reed, 2026-12-12,
// pc20-dev's mockup): it should look like something that could sit on
// smallgroupscoop.com, so it has no site nav, footer, theme or script, and
// one stylesheet (assets/css/pc20-dev.css). Every byte of it is built here.
// With no script, its CSP is stricter than the site's shared policy and goes
// on the response (PAGE_CSP), not in a meta tag.
//
// ⚠️ EVERYTHING IN THE JSON IS UNTRUSTED TEXT. It summarises commit messages
// from third parties' repositories, so it is treated as a stranger's input:
// plain text only (no HTML, no Markdown; esc() on every field), https only,
// and a highlight's links go only to FORGE_HOSTS. A link to anywhere else
// renders its label as plain text. An accent is a #rrggbb or nothing. Every
// list and string has a cap (CAPS); anything over it is cut, never a failed page.
//
// ⚠️ THE STATIC HOST ANSWERS 200 FOR A FILE THAT IS NOT THERE (relay.mynostr.app
// serves Nostr at the same origin; a missing path is 200 text/plain), so a
// miss is any answer that is not JSON, exactly as /api/data/* reads it.
//
// CACHING: each JSON file is kept in the edge cache (caches.default) and is
// fresh for FRESH_MS, so a new upload shows within about fifteen minutes.
// Past that, the kept copy is served at once and refreshed behind the response;
// if the host is down, the last good copy keeps serving for STALE_SECS. A host
// that is down with nothing kept is a 503, never cached.
//
// noindex on the response (a Function's response never gets `_headers`) and in
// the document; the page is in no sitemap, nav or footer. It is not private:
// the page and the JSON are public to anyone with the address.
import { headOf, assetGet } from "../_shared/head.js";
import { PAGE_HEADERS } from "../_shared/page-headers.js";

export const SOURCE = "https://relay.mynostr.app/pc20-dev/";
export const FORGE_HOSTS = new Set(["github.com", "gitlab.com", "codeberg.org"]);
export const CAPS = Object.freeze({
  name: 80, blurb: 600, intro: 1000, highlight: 400, label: 40,
  projects: 100, maintainers: 10, highlights: 50, links: 20, reports: 520,
});
export const MAX_REPORT_BYTES = 512 * 1024;
export const MAX_INDEX_BYTES = 64 * 1024;
const FRESH_MS = 15 * 60 * 1000;
const STALE_SECS = 30 * 86400;
const TIMEOUT_MS = 5000;
const SCHEMA = 1;

/* No script on this page, so none is allowed; styles are the one stylesheet
   plus the per-project accent, an inline custom property (`--a`). */
export const PAGE_CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const STYLESHEET = "/assets/css/pc20-dev.css?v=ob-v416";
/* pc20-dev's mockup palette, for a project whose JSON names no accent. */
const PALETTE = ["#3cc8e8", "#f0a24a", "#6fa8ff", "#ff6b8a", "#b48cff", "#4fd1a5", "#f2c94c"];

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ── Sanitizing ─────────────────────────────────────────────────────────────

const ID_RE = /^\d{4}-\d{2}-\d{2}$/;
const NPUB_RE = /^npub1[02-9ac-hj-np-z]{58}$/;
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
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/**
 * The report as this page will draw it, or { error }. Anything malformed in a
 * project, a maintainer or a link is dropped or shown as plain text; only a
 * file that is not a report at all is an error.
 */
export function sanitizeReport(raw) {
  const r = obj(raw);
  if (!r) return { error: "not a report" };
  if (r.schema !== SCHEMA) return { error: `schema ${String(r.schema).slice(0, 12)}` };
  const id = dateId(r.id);
  if (!id) return { error: "no id" };
  const projects = [];
  for (const p0 of list(r.projects, CAPS.projects)) {
    const p = obj(p0);
    const name = p && cleanText(p.name, CAPS.name);
    if (!name) continue;
    const repo = forgeUrl(p.repo);
    const site = httpsUrl(p.site);
    const maintainers = [];
    for (const m0 of list(p.maintainers, CAPS.maintainers)) {
      const m = obj(m0);
      if (!m) continue;
      const npub = typeof m.npub === "string" && NPUB_RE.test(m.npub) ? m.npub : null;
      const mname = cleanText(m.name, CAPS.name);
      if (!mname && !npub) continue;
      maintainers.push({ name: mname || `${npub.slice(0, 12)}…`, npub, picture: httpsUrl(m.picture)?.href || null });
    }
    const highlights = [];
    for (const h0 of list(p.highlights, CAPS.highlights)) {
      const h = obj(h0);
      const text = h && cleanText(h.text, CAPS.highlight);
      if (!text) continue;
      const links = [];
      for (const l0 of list(h.links, CAPS.links)) {
        const l = obj(l0);
        if (!l) continue;
        const url = forgeUrl(l.url)?.href || null;
        const label = cleanText(l.label, CAPS.label) || (url ? "link" : "");
        if (label) links.push({ label, url });
      }
      highlights.push({ text, links });
    }
    projects.push({
      name,
      key: typeof p.id === "string" && PROJECT_ID_RE.test(p.id) ? p.id : null,
      accent: typeof p.accent === "string" && ACCENT_RE.test(p.accent) ? p.accent.toLowerCase() : null,
      repo: repo?.href || null,
      site: site && (!repo || site.href !== repo.href) ? site.href : null,
      siteHost: site?.hostname.replace(/^www\./, "") || null,
      blurb: cleanText(p.blurb, CAPS.blurb),
      maintainers,
      highlights,
    });
  }
  return {
    report: {
      id,
      from: dateId(r.period_from),
      to: dateId(r.period_to),
      intro: cleanText(r.intro, CAPS.intro),
      projects,
    },
  };
}

/** The index as this page reads it, or { error }. Newest first, one per id. */
export function sanitizeIndex(raw) {
  const r = obj(raw);
  if (!r) return { error: "not an index" };
  if (r.schema !== SCHEMA) return { error: `schema ${String(r.schema).slice(0, 12)}` };
  const seen = new Set();
  const reports = [];
  for (const e0 of list(r.reports, CAPS.reports)) {
    const e = obj(e0);
    const id = e && dateId(e.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    reports.push({
      id, from: dateId(e.period_from), to: dateId(e.period_to),
      projects: count(e.projects), updates: count(e.updates), active: count(e.active_projects),
    });
  }
  reports.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const latest = dateId(r.latest) || reports[0]?.id || null;
  return { index: { latest, reports } };
}

// ── Rendering ──────────────────────────────────────────────────────────────

/* en-US in UTC, pinned: the same words on every edge. */
const part = (id, opts) => new Date(`${id}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
const mon = (id) => part(id, { month: "short" });
const dayOf = (id) => Number(id.slice(8, 10));
const yearOf = (id) => id.slice(0, 4);

/** "Dec 8–13, 2026"; "Nov 30 – Dec 6, 2026"; "Dec 29, 2026 – Jan 4, 2027";
 *  "Dec 14, 2026" when the report names no period. */
export function weekRange({ id, from, to }) {
  if (!from || !to) return `${mon(id)} ${dayOf(id)}, ${yearOf(id)}`;
  if (yearOf(from) !== yearOf(to)) return `${mon(from)} ${dayOf(from)}, ${yearOf(from)} – ${mon(to)} ${dayOf(to)}, ${yearOf(to)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${mon(from)} ${dayOf(from)}–${dayOf(to)}, ${yearOf(to)}`;
  return `${mon(from)} ${dayOf(from)} – ${mon(to)} ${dayOf(to)}, ${yearOf(to)}`;
}
const shortDay = (e) => { const d = e.from || e.id; return `${mon(d)} ${dayOf(d)}`; };
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Unique section keys: the project's own `id` where it gave one, else
 *  one from its name. */
export function projectKeys(projects) {
  const used = new Set();
  return projects.map((p) => {
    const base = p.key || p.name.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
    let s = base;
    for (let i = 2; used.has(s); i++) s = `${base}-${i}`;
    used.add(s);
    return s;
  });
}

/** The project's accent, or one from the palette that stays the same for
 *  that name every week. */
export function accentOf(p) {
  if (p.accent) return p.accent;
  let h = 0;
  for (const c of p.name) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const initial = (name) => (Array.from(String(name).replace(/[^\p{L}\p{N}]/gu, ""))[0] || "?").toUpperCase();

function personHtml(m) {
  const face = `<span class="av" aria-hidden="true">${esc(initial(m.name))}${
    m.picture ? `<img src="${esc(m.picture)}" alt="" width="24" height="24" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}</span>`;
  return `<span class="person">${face}${m.npub ? `<a href="/booster/${esc(m.npub)}">${esc(m.name)}</a>` : esc(m.name)}</span>`;
}

function weekNavHtml(report, index) {
  const rows = index?.reports || [];
  const at = rows.findIndex((e) => e.id === report.id);
  const newer = at > 0 ? rows[at - 1] : null;
  const older = at !== -1 && at + 1 < rows.length ? rows[at + 1] : null;
  return `<nav class="weeknav" aria-label="Weeks">${
    older ? `<a href="/pc20-dev/${esc(older.id)}" rel="prev">← ${esc(shortDay(older))}</a>` : `<span class="off" aria-hidden="true">←</span>`
  }<span class="cur">Week of ${esc(weekRange(report))}</span>${
    newer ? `<a href="/pc20-dev/${esc(newer.id)}" rel="next">${esc(shortDay(newer))} →</a>` : `<span class="off" aria-hidden="true">→</span>`
  }</nav>`;
}

function updatesHtml(report, keys) {
  const cards = [];
  const quiet = [];
  report.projects.forEach((p, i) => {
    if (!p.highlights.length) { quiet.push(p.name); return; }
    const items = p.highlights.map((h) => `<li>${esc(h.text)}${h.links.map((l) => (l.url
      ? `<a class="sha" href="${esc(l.url)}" rel="noopener">${esc(l.label)}</a>`
      : `<span class="sha">${esc(l.label)}</span>`)).join("")}</li>`).join("");
    cards.push(`<article class="card" style="--a:${accentOf(p)}"><h3><a href="#p-${esc(keys[i])}">${esc(p.name)}</a><small>${plural(p.highlights.length, "update")}</small></h3><ul class="hl">${items}</ul></article>`);
  });
  const none = !cards.length && !quiet.length ? `<p class="quiet">No project changed this week.</p>` : "";
  return `<section aria-labelledby="pc20-updates"><h2 class="label" id="pc20-updates">Updates This Week</h2>${
    report.intro ? `<p class="intro">${esc(report.intro)}</p>` : ""}${cards.join("")}${
    quiet.length ? `<p class="quiet">No public changes this week: ${esc(quiet.join(", "))}.</p>` : ""}${none}</section>`;
}

function projectsHtml(report, keys) {
  if (!report.projects.length) return "";
  const cells = report.projects.map((p, i) => {
    const links = [
      p.site ? `<a href="${esc(p.site)}" rel="noopener">${esc(p.siteHost)}</a>` : "",
      p.repo ? `<a href="${esc(p.repo)}" rel="noopener">Source</a>` : "",
    ].join("");
    return `<div class="proj" id="p-${esc(keys[i])}" style="--a:${accentOf(p)}"><h3>${esc(p.name)}</h3>${
      p.blurb ? `<p>${esc(p.blurb)}</p>` : ""}${links ? `<div class="links">${links}</div>` : ""}${
      p.maintainers.length ? `<div class="who">Maintained by ${p.maintainers.map(personHtml).join(" ")}</div>` : ""}</div>`;
  }).join("");
  return `<section aria-labelledby="pc20-projects"><h2 class="label" id="pc20-projects">The Projects</h2><div class="grid">${cells}</div></section>`;
}

const activity = (updates, active) => `${plural(updates, "update")} across ${plural(active, "project")}`;

function pastHtml(index, current) {
  if (!index?.reports?.length) return "";
  const rows = index.reports.map((e) => {
    const mine = current && e.id === current.id;
    const what = mine
      ? activity(current.projects.reduce((n, p) => n + p.highlights.length, 0), current.projects.filter((p) => p.highlights.length).length)
      : e.updates != null && e.active != null ? activity(e.updates, e.active)
        : e.projects != null ? plural(e.projects, "project") : "";
    return `<li${mine ? ` class="now"` : ""}><a href="/pc20-dev/${esc(e.id)}"${mine ? ` aria-current="page"` : ""}>${esc(weekRange(e))}</a>${what ? `<span>${esc(what)}</span>` : ""}</li>`;
  }).join("");
  return `<section aria-labelledby="pc20-past"><h2 class="label" id="pc20-past">Past Weeks</h2><ul class="past">${rows}</ul></section>`;
}

/** The whole document around a body. */
export function documentHtml({ title, description, path, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<meta name="color-scheme" content="dark" />
<meta name="theme-color" content="#0c0f14" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<meta property="og:type" content="article" />
<meta property="og:url" content="https://onlyboosts.social${esc(path)}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:site_name" content="OnlyBoosts" />
<meta name="twitter:card" content="summary" />
<link rel="icon" type="image/png" href="/assets/onlyboosts_favicon.png?v=d5" />
<link rel="stylesheet" href="${STYLESHEET}" />
</head>
<body>
<header class="top"><div class="wrap"><a class="mark" href="/pc20-dev">podcasting 2<b>.</b>0 dev news</a><span class="home">weekly Podcasting 2.0 app development · on <a href="/">onlyboosts.social</a></span></div></header>
<main class="wrap">
${body}
</main>
<div class="wrap"><p class="foot">Built each Monday from public repository activity. Each update links to the commits behind it.</p></div>
</body>
</html>`;
}

const TITLE = "Podcasting 2.0 Dev News";

/** One week's page. */
export function reportPage(report, index, path) {
  const keys = projectKeys(report.projects);
  const updates = report.projects.reduce((n, p) => n + p.highlights.length, 0);
  const active = report.projects.filter((p) => p.highlights.length).length;
  const week = `Week of ${weekRange(report)}`;
  return documentHtml({
    title: `${TITLE}: ${week}`,
    description: report.intro || `${activity(updates, active)} in public Podcasting 2.0 app repositories, ${weekRange(report)}.`,
    path,
    body: weekNavHtml(report, index) + updatesHtml(report, keys) + projectsHtml(report, keys) + pastHtml(index, report),
  });
}

/** A page with no report to show, with the list of weeks if there is one. */
export function messagePage(line, index, path) {
  return documentHtml({
    title: TITLE,
    description: "A weekly report on what changed in public Podcasting 2.0 app repositories.",
    path,
    body: `<p class="msg">${esc(line)}</p>${pastHtml(index, null)}`,
  });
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
 * the host says it is not (any answer that is not JSON), { failed } when the
 * host could not be asked or sent something unreadable.
 */
export async function fetchSource(env, request, path, max, source = SOURCE) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    // A source that is a path is this deployment's own files (a preview's
    // sample, local dev); otherwise the static host.
    const resp = source.startsWith("/")
      ? await env.ASSETS.fetch(assetGet(request, source + path))
      : await fetch(source + path, { headers: { Accept: "application/json", "User-Agent": "OnlyBoosts-PC20/1.0" }, signal: ctrl.signal });
    if (resp.status === 404 || (resp.ok && !(resp.headers.get("content-type") || "").includes("json"))) return { missing: true };
    if (!resp.ok) return { failed: `status ${resp.status}` };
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
 */
export async function cachedSource(ctx, path, max, source = SOURCE) {
  const { env, request, waitUntil } = ctx;
  const cache = edgeCache();
  const key = new Request(new URL(`/__pc20-dev-data/${path}?src=${encodeURIComponent(source)}`, request.url).toString(), { method: "GET" });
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

function page(html, status, cache) {
  return new Response(html, {
    status,
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PAGE_CSP, "Cache-Control": cache, "X-Robots-Tag": "noindex" },
  });
}

export async function onRequestGet(context) {
  const { params } = context;
  const segs = Array.isArray(params?.path) ? params.path : params?.path ? [String(params.path)] : [];
  // /pc20-dev/ and /pc20-dev are the same page; anything past one segment is not a page.
  const wanted = segs.filter(Boolean);
  const asked = wanted.length === 1 ? dateId(wanted[0]) : null;
  const path = asked ? `/pc20-dev/${asked}` : "/pc20-dev";
  const say = (line, index, status, cache) => page(messagePage(line, index, path), status, cache);
  const DOWN = "The report could not be loaded just now. Try again in a few minutes.";

  if (wanted.length && !asked) return say("There is no report at this address.", null, 404, "public, max-age=300");

  const idx = await cachedSource(context, "index.json", MAX_INDEX_BYTES);
  const sane = idx.data !== undefined ? sanitizeIndex(idx.data) : null;
  const index = sane?.index || null;
  if (sane?.error) console.error("[pc20-dev] index.json unreadable", sane.error);

  const id = asked || index?.latest;
  if (!id) {
    if (idx.missing) return say("No report has been published yet.", null, 200, "public, max-age=60");
    console.error("[pc20-dev] index", idx.failed || "unreadable");
    return say(DOWN, null, 503, "no-store");
  }

  const got = await cachedSource(context, `reports/${id}.json`, MAX_REPORT_BYTES);
  if (got.missing) {
    return asked ? say("There is no report for that week.", index, 404, "public, max-age=300") : say(DOWN, index, 503, "no-store");
  }
  if (got.data === undefined) {
    console.error("[pc20-dev] report", id, got.failed);
    return say(DOWN, index, 503, "no-store");
  }
  const clean = sanitizeReport(got.data);
  if (!clean.report) {
    console.error("[pc20-dev] report", id, clean.error);
    return say("This report could not be shown.", index, 503, "no-store");
  }
  return page(reportPage(clean.report, index, path), 200, "public, max-age=300");
}

export const onRequestHead = headOf(onRequestGet);
