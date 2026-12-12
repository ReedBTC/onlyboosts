# Podcasting 2.0 Dev News

`/pc20-dev` is a weekly report on what changed in public Podcasting 2.0 app
repositories. Reed set it up on 2026-12-12: it lives here "for now", unlisted,
and is meant to be set up once and left alone. It may later be offered to the
Small Group Scoop as well, so the report is a self-contained JSON file that any
site can render its own way.

## Who Does What

- **The pc20-dev agent** (`/home/reed/pc20-dev`) owns the content. It reads the
  repositories, writes one report a week and uploads it.
- **This site** owns the page: the shell (`pc20-dev.html`), the Function that
  renders it (`functions/pc20-dev/[[path]].js`), and the stylesheet
  (`assets/css/pc20-dev.css`).

A new report needs no deploy. A deploy is a push to main, which needs Reed's go
every time, so the page reads the report from the static host on each request
and only the page itself is ever deployed.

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
 "reports": [{"id": "2026-12-14", "period_from": "2026-12-07", "period_to": "2026-12-13", "projects": 12}]}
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
    "name": "Podverse",
    "repo": "https://github.com/podverse/podverse",
    "site": "https://podverse.fm",
    "blurb": "plain text",
    "maintainers": [{"name": "…", "npub": "npub1…", "picture": "https://…"}],
    "highlights": [{"text": "plain text", "links": [{"label": "a1b2c3d", "url": "https://github.com/…/commit/…"}]}]
  }]
}
```

`site`, `npub`, `picture`, `intro` and `published_at` are optional. A change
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

The page is noindex (on the response and in the shell) and appears in no
sitemap, nav or footer. It is deliberately not in `robots.txt`: a Disallow
there would stop crawlers from reading the noindex. Anyone with the address can
read the page, and the JSON on the static host is public.

## Limitations

- The page shows only the reports the index lists; a report uploaded without an
  index entry is reachable only by its address.
- The forge list is three hosts. A project elsewhere needs a one-line change
  here and a deploy.
- A schema bump needs this page updated first, and that is a deploy.
