# Podcasting 2.0 Dev News

`/pc20-dev` is a weekly report on what changed in public Podcasting 2.0 app
repositories. Reed set it up on 2026-12-12: it lives here "for now", unlisted,
and is meant to be set up once and left alone. It may later be offered to the
Small Group Scoop as well, so the report is a self-contained JSON file that any
site can render its own way.

## Who Does What

- **The pc20-dev agent** (`/home/reed/pc20-dev`) owns the content. It reads the
  repositories, writes one report a week and uploads it.
- **This site** owns the page: the Function that renders it
  (`functions/pc20-dev/[[path]].js`) and its one stylesheet
  (`assets/css/pc20-dev.css`).

A new report needs no deploy. A deploy is a push to main, which needs Reed's go
every time, so the page reads the report from the static host on each request
and only the page itself is ever deployed.

## The Look

Reed's direction (2026-12-12, from pc20-dev's mockup at
`/home/reed/pc20-dev/weekly/mockup.py`): no banner, and a page that could sit on
smallgroupscoop.com without copying it. It takes their fonts, colours, shapes
and lines, and none of their banners:

- a dark ground only;
- the monospace stack with no webfont;
- square 2px corners;
- a 4px stripe in each project's accent down an update card's left edge;
- uppercase grey section labels over a 1px rule;
- dotted rules between bullets and rows.

So the page is its own document, not one of the site's shells. It has no site
nav, footer, theme or script, and a stricter CSP than the site's shared policy
(`PAGE_CSP`: no script source at all), sent on the response. **There is no
top-level `pc20-dev.html`**, because `sync-partials.js` would put the site's nav
on it and swap its footer for the site's.

The page, top to bottom:

- **The header.** A one-line wordmark ("podcasting 2.0 dev news") and a line
  linking onlyboosts.social.
- **Week navigation.** "Week of Dec 8–13, 2026" between ← to the older week
  and → to the newer.
- **Updates This Week.** A card per project that changed, with bullets only.
  The projects with no changes share one line: "No public changes this week:
  X, Y."
- **The Projects.** Each project's blurb, site and source links, and
  maintainer, apart from the week's updates.
- **Past Weeks.** Every report, with "N updates across M projects".

## Where The Report Lives

```
https://relay.mynostr.app/pc20-dev/index.json
https://relay.mynostr.app/pc20-dev/reports/<id>.json
```

The host is the one the collector uploads the site's data to (Caddy on the VPS).
pc20-dev uploads with its own key, locked by rrsync to `pc20-dev/` alone. It
never uses `relay_mynostr_ed25519`, which is shared by Local Bitcoiners and
OnlyBoosts and can write their whole tree.

Upload rules:

- The report first, then `index.json`, so the index never names a file that is
  not there yet.
- Never `--delete`; earlier weeks stay. A correction overwrites the same id.
- The host answers 200 with text for a file that is not there, so the page
  treats any answer that is not JSON as missing.

## The Files

`index.json`:

```json
{"schema": 1, "latest": "2026-12-14",
 "reports": [{"id": "2026-12-14", "period_from": "2026-12-07", "period_to": "2026-12-13",
              "projects": 7, "updates": 36, "active_projects": 7}]}
```

`reports/<id>.json`, where the id is the Monday the report covers and is also
the address, `/pc20-dev/<id>`:

```json
{
  "schema": 1,
  "id": "2026-12-14",
  "period_from": "2026-12-07",
  "period_to": "2026-12-13",
  "published_at": "2026-12-14T14:00:00Z",
  "intro": "plain text",
  "projects": [{
    "id": "podverse",
    "accent": "#6fa8ff",
    "name": "Podverse",
    "repo": "https://github.com/podverse/podverse",
    "site": "https://podverse.fm",
    "blurb": "plain text",
    "maintainers": [{"name": "…", "npub": "npub1…", "picture": "https://…"}],
    "highlights": [{"text": "plain text", "links": [{"label": "a1b2c3d", "url": "https://github.com/…/commit/…"}]}]
  }]
}
```

`site`, `npub`, `picture`, `intro` and `published_at` are optional, and so are:

- a project's `id`: a lowercase slug, which becomes the project's address on
  the page (`#p-podverse`). Without it, the address comes from the name.
- a project's `accent`: a `#rrggbb` colour. Without it, a palette colour is
  chosen from the name, the same every week.
- an index row's `updates` and `active_projects`, the counts Past Weeks shows.
  Without them, a row shows its project count. A change
that an older page would draw wrongly bumps `schema`; an optional field added
does not.

## What The Page Enforces

The report summarises commit messages from other people's repositories, so the
page treats it as untrusted text.

- **Plain text only.** Every field is escaped; HTML and Markdown show as typed.
- **Links.** A highlight's links and the `repo` go only to github.com,
  gitlab.com and codeberg.org; any other address renders its label as plain
  text. `site` and `picture` may be any https address. Nothing that is not
  https, and nothing with a port or credentials.
- **npubs.** A valid npub links to `/booster/<npub>`; anything else, hex
  included, links nowhere. A maintainer with no picture shows an initial.
- **Accents.** A `#rrggbb` or nothing; the value goes into a style attribute,
  so nothing else is let through.
- **Caps.** Names 80 characters, blurb 600, intro 1,000, highlight 400, link
  label 40; 100 projects, 10 maintainers, 50 highlights and 20 links each; 512
  KB a report and 64 KB the index. Anything over a cap is cut, never a failed
  page.

## Freshness And Failure

Each file is kept in the edge cache and is fresh for fifteen minutes, so an
upload shows within about that. A stale copy is served at once and refreshed
behind the response. If the host is down, the last good copy keeps serving for
thirty days. With nothing kept, a host that is down is a 503 that is never
cached. Before the first upload the page says no report has been published.

## Unlisted Is Not Private

The page is noindex (on the response and in the document) and appears in no
sitemap, nav or footer. It is deliberately not in `robots.txt`: a Disallow
there would stop crawlers from reading the noindex. Anyone with the address can
read the page, and the JSON on the static host is public.

## Limitations

- The page shows only the reports the index lists; a report uploaded without an
  index entry is reachable only by its address.
- The forge list is three hosts. A project elsewhere needs a one-line change
  here and a deploy.
- A schema bump needs this page updated first, and that is a deploy.
