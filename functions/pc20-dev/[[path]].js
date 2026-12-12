// GET /pc20-dev and /pc20-dev/<YYYY-MM-DD> — PODCASTING 2.0 DEV NEWS, a weekly
// report on what changed in public Podcasting 2.0 app repositories.
//
// Reed, 2026-12-12: unlisted ("for now"), at onlyboosts.social/pc20-dev, and
// "set it up and kind of forget about it". The report is written by another
// agent, pc20-dev (/home/reed/pc20-dev), which owns the content; this site
// owns the page. docs/pc20-dev.md has the arrangement.
//
// ⚠️ A NEW REPORT NEEDS NO DEPLOY. pc20-dev uploads JSON to SOURCE each week and
// this Function renders whatever is there, so a weekly report never needs a
// push to main (which needs Reed's go every time). The page shell is the only
// thing that deploys.
//
//   SOURCE/index.json            { schema, latest, reports: [{ id, period_from, period_to, projects }] }
//   SOURCE/reports/<id>.json     one week; the shape is sanitizeReport's
//
// ⚠️ EVERYTHING IN THE JSON IS UNTRUSTED TEXT. It summarises commit messages
// from third parties' repositories, so it is treated as a stranger's input:
// plain text only (no HTML, no Markdown; esc() on every field), https only,
// and a highlight's links go only to FORGE_HOSTS. A link to anywhere else
// renders its label as plain text. Every list and string has a cap (CAPS), and
// anything over it is cut, never a failed page.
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
// the shell; the page is in no sitemap, nav or footer. It is not private: the
// page and the JSON are public to anyone with the address.
import { headOf, assetGet } from "../_shared/head.js";
import { PAGE_HEADERS, withPageHeaders } from "../_shared/page-headers.js";

export const SOURCE = "https://relay.mynostr.app/pc20-dev/";
export const FORGE_HOSTS = new Set(["github.com", "gitlab.com", "codeberg.org"]);
const FORGE_NAMES = { "github.com": "GitHub", "gitlab.com": "GitLab", "codeberg.org": "Codeberg" };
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

const OPEN = "<!--OB:PC20-->";
const CLOSE = "<!--/OB:PC20-->";
const HEAD_OPEN = "<!--OB:PC20-HEAD-->";
const HEAD_CLOSE = "<!--/OB:PC20-HEAD-->";
const TITLE = "Podcasting 2.0 Dev News";

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ── Sanitizing ─────────────────────────────────────────────────────────────

const ID_RE = /^\d{4}-\d{2}-\d{2}$/;
const NPUB_RE = /^npub1[02-9ac-hj-np-z]{58}$/;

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
      repo: repo?.href || null,
      repoHost: repo?.hostname || null,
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
      published: typeof r.published_at === "string" && !Number.isNaN(Date.parse(r.published_at)) ? new Date(r.published_at) : null,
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
    const n = Number(e.projects);
    reports.push({ id, from: dateId(e.period_from), to: dateId(e.period_to), projects: Number.isInteger(n) && n >= 0 ? n : null });
  }
  reports.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const latest = dateId(r.latest) || reports[0]?.id || null;
  return { index: { latest, reports } };
}

// ── Rendering ──────────────────────────────────────────────────────────────

const MONTH_DAY = { timeZone: "UTC", month: "long", day: "numeric" };
const FULL = { ...MONTH_DAY, year: "numeric" };
const day = (id, opts) => new Date(`${id}T00:00:00Z`).toLocaleDateString("en-US", opts);

/** "December 7 to December 13, 2026"; across a year end, both years. */
export function periodText({ id, from, to }) {
  if (from && to) {
    return from.slice(0, 4) === to.slice(0, 4)
      ? `${day(from, MONTH_DAY)} to ${day(to, FULL)}`
      : `${day(from, FULL)} to ${day(to, FULL)}`;
  }
  return `Week of ${day(id, FULL)}`;
}

/** URL-safe section ids from the project names, unique, never one the
 *  page already uses (the nav's, the footer's). */
export function slugsFor(names, taken = new Set()) {
  const used = new Set(taken);
  return names.map((n) => {
    const base = n.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";
    let s = base;
    for (let i = 2; used.has(s); i++) s = `${base}-${i}`;
    used.add(s);
    return s;
  });
}

const initial = (name) => (Array.from(String(name).replace(/[^\p{L}\p{N}]/gu, ""))[0] || "?").toUpperCase();

function personHtml(m) {
  // The picture sits over the initial: one that fails to load (alt="") draws
  // nothing, and the initial shows through, with no script.
  const face = `<span class="pc20-avatar" aria-hidden="true"><span class="pc20-initial">${esc(initial(m.name))}</span>${
    m.picture ? `<img src="${esc(m.picture)}" alt="" width="24" height="24" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}</span>`;
  return m.npub
    ? `<a class="pc20-person" href="/booster/${esc(m.npub)}">${face}${esc(m.name)}</a>`
    : `<span class="pc20-person">${face}${esc(m.name)}</span>`;
}

const joinAnd = (xs) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function projectHtml(p, slug) {
  const people = p.maintainers.length
    ? `<span class="pc20-people">Maintained by ${joinAnd(p.maintainers.map(personHtml))}</span>` : "";
  const links = [
    p.site ? `<a href="${esc(p.site)}" rel="noopener">${esc(p.siteHost)}</a>` : "",
    p.repo ? `<a href="${esc(p.repo)}" rel="noopener">Source on ${esc(FORGE_NAMES[p.repoHost] || p.repoHost)}</a>` : "",
  ].filter(Boolean).join("");
  const meta = people || links ? `<p class="pc20-meta">${people}${links ? `<span class="pc20-links">${links}</span>` : ""}</p>` : "";
  const items = p.highlights.map((h) => {
    const refs = h.links.map((l) => (l.url
      ? `<a class="pc20-ref" href="${esc(l.url)}" rel="noopener">${esc(l.label)}</a>`
      : `<span class="pc20-ref">${esc(l.label)}</span>`)).join("");
    return `<li>${esc(h.text)}${refs ? ` <span class="pc20-refs">${refs}</span>` : ""}</li>`;
  }).join("");
  return `<section class="pc20-project" id="${esc(slug)}">
    <h2>${esc(p.name)}</h2>
    ${meta}
    ${p.blurb ? `<p class="pc20-blurb">${esc(p.blurb)}</p>` : ""}
    ${items ? `<ul class="pc20-highlights">${items}</ul>` : ""}
  </section>`;
}

function archiveHtml(index, currentId) {
  if (!index?.reports?.length) return "";
  const rows = index.reports.map((e) => {
    const label = esc(periodText(e));
    const n = e.projects != null ? ` <small>${e.projects} project${e.projects === 1 ? "" : "s"}</small>` : "";
    return e.id === currentId
      ? `<li aria-current="page"><strong>${label}</strong>${n}</li>`
      : `<li><a href="/pc20-dev/${esc(e.id)}">${label}</a>${n}</li>`;
  }).join("");
  return `<section class="pc20-archive" id="all-reports"><h2>All Reports</h2><ul>${rows}</ul></section>`;
}

/** The page body for one report, and the archive under it. */
export function reportHtml(report, index, taken) {
  const slugs = slugsFor(report.projects.map((p) => p.name), taken);
  const toc = report.projects.length > 1
    ? `<nav class="toc" aria-labelledby="pc20-toc-title"><h2 class="toc-title" id="pc20-toc-title">Projects</h2><ol class="toc-list">${
      report.projects.map((p, i) => `<li><a href="#${esc(slugs[i])}">${esc(p.name)}</a></li>`).join("")}</ol></nav>` : "";
  const published = report.published ? `Published ${esc(report.published.toLocaleDateString("en-US", FULL))}. ` : "";
  return `${report.intro ? `<p class="lede pc20-intro">${esc(report.intro)}</p>` : ""}
  ${toc}
  <div class="prose pc20">
    ${report.projects.length ? report.projects.map((p, i) => projectHtml(p, slugs[i])).join("") : `<p>No project changed this week.</p>`}
    ${archiveHtml(index, report.id)}
    <p class="pc20-foot">${published}Compiled from public repository activity; each item links to the commits or releases behind it.</p>
  </div>`;
}

/** The body for a page with no report to show, with the archive if there is one. */
export function messageHtml(line, index) {
  return `<div class="prose pc20"><p class="lede">${esc(line)}</p>${archiveHtml(index, null)}</div>`;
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

function fill(html, open, close, block) {
  const s = html.indexOf(open);
  const e = html.indexOf(close);
  return s !== -1 && e > s ? html.slice(0, s) + block + html.slice(e + close.length) : html;
}

/** The head and header for a report (or for no report: the shell's own). */
export function withHead(html, report, path) {
  if (!report) return html;
  const period = periodText(report);
  const desc = report.intro || `What changed in public Podcasting 2.0 app repositories, ${period}.`;
  // ⚠️ A FUNCTION AS EVERY REPLACEMENT: a string expands $& and friends, and
  // the text is a stranger's (the search XSS of 2026-12-10).
  return fill(html, HEAD_OPEN, HEAD_CLOSE, `<p>${esc(period)}</p>`)
    .replace(`<title>${TITLE} — OnlyBoosts</title>`, () => `<title>${esc(`${TITLE}: ${period}`)} — OnlyBoosts</title>`)
    .replace(/<meta property="og:title" content="[^"]*" \/>/, () => `<meta property="og:title" content="${esc(`${TITLE}: ${period}`)}" />`)
    .replace(/<meta property="og:description" content="[^"]*" \/>/, () => `<meta property="og:description" content="${esc(desc)}" />`)
    .replace(/<meta property="og:url" content="[^"]*" \/>/, () => `<meta property="og:url" content="https://onlyboosts.social${esc(path)}" />`);
}

const takenIds = (html) => new Set(Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]));

function page(html, status, cache) {
  return new Response(html, {
    status,
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache, "X-Robots-Tag": "noindex" },
  });
}

export async function onRequestGet(context) {
  const { request, env, params } = context;
  const segs = Array.isArray(params?.path) ? params.path : params?.path ? [String(params.path)] : [];
  // /pc20-dev/ and /pc20-dev are the same page; anything past one segment is not a page.
  const wanted = segs.filter(Boolean);
  const asked = wanted.length === 1 ? dateId(wanted[0]) : null;

  const shell = await env.ASSETS.fetch(assetGet(request, "/pc20-dev"));
  if (shell.status >= 300 && shell.status < 400) {
    console.error("[pc20-dev] asset server redirected the shell to", shell.headers.get("location"));
    return new Response("This page is temporarily unavailable.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!shell.ok) return withPageHeaders(shell);
  const html = await shell.text();
  const say = (line, index, status, cache) => page(fill(html, OPEN, CLOSE, messageHtml(line, index)), status, cache);

  if (wanted.length && !asked) return say("There is no report at this address.", null, 404, "public, max-age=300");

  const idx = await cachedSource(context, "index.json", MAX_INDEX_BYTES);
  const index = idx.data !== undefined ? sanitizeIndex(idx.data).index || null : null;
  if (idx.data !== undefined && !index) console.error("[pc20-dev] index.json unreadable", sanitizeIndex(idx.data).error);

  const id = asked || index?.latest;
  if (!id) {
    if (idx.missing) return say("No report has been published yet.", null, 200, "public, max-age=60");
    console.error("[pc20-dev] index", idx.failed || "unreadable");
    return say("The report could not be loaded just now. Try again in a few minutes.", null, 503, "no-store");
  }

  const got = await cachedSource(context, `reports/${id}.json`, MAX_REPORT_BYTES);
  if (got.missing) {
    return asked
      ? say("There is no report for that date.", index, 404, "public, max-age=300")
      : say("The report could not be loaded just now. Try again in a few minutes.", index, 503, "no-store");
  }
  if (got.data === undefined) {
    console.error("[pc20-dev] report", id, got.failed);
    return say("The report could not be loaded just now. Try again in a few minutes.", index, 503, "no-store");
  }
  const clean = sanitizeReport(got.data);
  if (!clean.report) {
    console.error("[pc20-dev] report", id, clean.error);
    return say("This report could not be shown.", index, 503, "no-store");
  }
  const body = reportHtml(clean.report, index, takenIds(html));
  const out = withHead(fill(html, OPEN, CLOSE, body), clean.report, asked ? `/pc20-dev/${id}` : "/pc20-dev");
  return page(out, 200, "public, max-age=300");
}

export const onRequestHead = headOf(onRequestGet);
