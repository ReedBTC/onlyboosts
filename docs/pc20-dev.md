# Podcasting 2.0 Dev News

`/pc20-dev` is a weekly report on what changed in open source and public
Podcasting 2.0 software: open repositories, and a closed app's public
changelog. Its page title is **Podcasting 2.0 Open Source / Public Software
Updates** (Reed, 2026-12-12); "Dev News" is the project's name among the
agents, not on the page. Reed set it up on 2026-12-12: it lives here "for now", unlisted,
and is meant to be set up once and left alone. It may later be offered to the
Small Group Scoop as well, so the report is a self-contained JSON file that any
site can render its own way.

## Who Does What

- **The pc20-dev agent** (`/home/reed/pc20-dev`) owns the content. It reads the
  repositories, writes one report a week and pushes it to its own public
  repository, `ReedBTC/pc20-updates`.
- **This site** owns the page: the Function that renders it
  (`functions/pc20-dev/[[path]].js`) and its one stylesheet
  (`assets/css/pc20-dev.css`).

A new report needs no deploy. A deploy is a push to main, which needs Reed's go
every time, so the page reads the report from that repository and only the
page itself is ever deployed.

## The Look

Reed's direction (2026-12-12, two rounds of pc20-dev's mockup at
`/home/reed/pc20-dev/weekly/mockup.py`): no banner; keep the site's nav and
footer, and "put this kind of in the middle on that page". The middle is one
dark block that could sit on smallgroupscoop.com without copying it. It takes
their fonts, colours, shapes and lines, and none of their banners:

- a dark ground, in both of the site's themes;
- the monospace stack with no webfont;
- square 2px corners;
- a 4px stripe in each project's accent down an update card's left edge;
- uppercase grey section labels over a 1px rule;
- dotted rules between bullets and rows.

The shell is `pc20-dev.html`, with the site's nav, footer and shared CSP; the
Function fills its `<!--OB:PC20-->` pair. **Every rule in
`assets/css/pc20-dev.css` is under `.pc20`** (or is `.pc20-main`), so nothing
reaches the nav or footer; the test holds it.

The block, top to bottom:

- **The name.** "Podcasting 2.0 Open Source / Public Software Updates" in
  Title Case, the page's only heading of its own. Reed's words; on a phone it
  wraps rather than being shortened.
- **The Apps.** A small tile per app: its name, its tagline, and "See more"
  (a `<details>`, so no script) with the description, the app's links and the
  maintainer. An opened tile spans two columns. A project that ships two apps
  from one codebase (BoostMeBitch and BoostMeBuddy) lists them in `apps`:
  a tile each here, one card under Recent Updates.
- **The period.** "Dec 8–13, 2026" between ← to the older week and → to the
  newer.
- **Recent Updates** (the report's `title`), with "Last updated" and the
  report's `updated_at` at the right. A card per app that changed, with its
  bullets and "last update" and its `last_activity`, **newest first** (Reed,
  2026-12-12: "in order of most recently updated"); a tie keeps the report's
  order, and a card with no date follows the dated ones. The apps with no
  changes share one line, in the report's order: "No public changes in this
  period: X, Y." The Apps keep the report's order too.
- **Past Weeks.** Every report, with "N updates across M projects".
- **The foot.** "Built each Monday from public repositories and public
  changelogs. Each update links to its source."

## Where The Report Lives

```
https://raw.githubusercontent.com/ReedBTC/pc20-updates/main/index.json
https://raw.githubusercontent.com/ReedBTC/pc20-updates/main/reports/<id>.json
```

A public GitHub repository of pc20-dev's own, since 2026-12-12. Reed moved it
off `relay.mynostr.app` the day it was built: that host may be taken down, and
the report has no business there. No upload key is involved; pc20-dev pushes
with its own GitHub access.

Upload rules:

- The report and `index.json` go in one commit, so the index never names a
  file that is not there.
- Earlier weeks stay. A correction overwrites the same id.
- GitHub serves every file as `text/plain`, so the page parses the body as
  JSON whatever its type. A 404 is a missing file; a 200 that does not parse
  is a failure, and the last good copy keeps serving.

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
  "title": "Recent Updates",
  "updated_at": "2026-12-14",
  "published_at": "2026-12-14T14:00:00Z",
  "intro": "plain text",
  "projects": [{
    "id": "podverse",
    "accent": "#6fa8ff",
    "kind": "open",
    "name": "Podverse",
    "tagline": "one line",
    "blurb": "plain text",
    "links": [{"label": "podverse.fm", "url": "https://podverse.fm"},
              {"label": "podverse/podverse", "url": "https://github.com/podverse/podverse"}],
    "last_activity": "2026-12-12",
    "maintainers": [{"name": "…", "npub": "npub1…", "show": "<podcast:guid>", "github": "https://github.com/…", "picture": "https://…"}],
    "highlights": [{"text": "plain text", "links": [{"label": "a1b2c3d", "url": "https://github.com/…/commit/…"}]}]
  }]
}
```

Everything but `schema`, `id`, a project's `name` and a highlight's `text` is
optional. Some optional fields change what the page shows:

- a project's `id`: a lowercase slug, which becomes the project's address on
  the page (`#p-podverse`). Without it, the address comes from the name.
- a project's `accent`: a `#rrggbb` colour. Without it, a palette colour is
  chosen from the name, the same every week.
- a project's `kind`: `open`, or `changelog` for a closed app whose updates
  come from a public changelog page (V4V Music, coming).
- a project's `links`: its site, every repo, any extra such as a beta. Without
  them, the older `site` and `repo` stand in.
- a project's `apps`: up to five, each `{name, id?, tagline?, blurb?,
  links?, accent?}`, for one codebase that ships as more than one app. The
  Apps draws a tile per app, with its own words and links and the project's
  maintainers; Recent Updates still draws one card, under the project's
  `name`. The first app's tile takes the project's address (`#p-boostmebitch`),
  so the card's link lands on it; the others take their own `id` or name
  (`#p-boostmebuddy`). An app with no `accent` takes the project's, and its
  link hosts count as the project's own for a `changelog` app. Without `apps`,
  or with no app that has a name, the project draws its own tile.
- a maintainer's `show`: the `podcast:guid` of a show they host, linked to
  `/show/<guid>` when they have no npub. For someone known here only by
  their podcast.
- a maintainer's `github`: their profile, linked when they have neither an
  npub nor a `show`.
- `title` defaults to "Recent Updates"; a missing `updated_at` or
  `last_activity` shows nothing in its place.
- an index row's `updates` and `active_projects`, the counts Past Weeks shows.
  Without them, a row shows its project count.

A change
that an older page would draw wrongly bumps `schema`; an optional field added
does not.

## What The Page Enforces

The report summarises commit messages from other people's repositories, so the
page treats it as untrusted text.

- **Plain text only.** Every field is escaped; HTML and Markdown show as typed.
- **Links.** A highlight's links go only to github.com, gitlab.com and
  codeberg.org, or, for a `changelog` app, also to the hosts of that app's own
  `links`. Any other address renders its label as plain text. An app's `links`
  and pictures may be any https address (a TestFlight beta, an avatar on
  avatars.githubusercontent.com); a maintainer's `github` must be on one of
  the three forges. Nothing that is not https, and nothing with a port or
  credentials.
- **npubs.** A valid npub links to `/booster/<npub>`; anything else, hex
  included, links nowhere. A `show` that is not a GUID links nowhere. A maintainer with no picture shows an initial.
- **Accents.** A `#rrggbb` or nothing; the value goes into a style attribute,
  so nothing else is let through.
- **Caps.** Names 80 characters, tagline 140, blurb 600, intro 1,000,
  highlight 400, link label 60, title 60; 100 projects, 5 apps a project, 10
  maintainers, 10 app links, 50 highlights and 20 links each; 512
  KB a report and 64 KB the index. Anything over a cap is cut, never a failed
  page.

## Freshness And Failure

Each file is kept in the edge cache and is fresh for fifteen minutes;
GitHub's own cache adds up to five, so a push shows within about twenty. A stale copy is served at once and refreshed
behind the response. If the host is down, the last good copy keeps serving for
thirty days. With nothing kept, a host that is down is a 503 that is never
cached. Before the first upload the page says no report has been published.

## Unlisted Is Not Private

The page is noindex (on the response and in the shell) and appears in no
sitemap, nav or footer. It is deliberately not in `robots.txt`: a Disallow
there would stop crawlers from reading the noindex. Anyone with the address can
read the page, and the JSON is in a public repository.

## Limitations

- The page shows only the reports the index lists; a report uploaded without an
  index entry is reachable only by its address.
- The forge list is three hosts. A project elsewhere needs a one-line change
  here and a deploy.
- A schema bump needs this page updated first, and that is a deploy.
