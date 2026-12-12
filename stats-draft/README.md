# Stats Page Draft

Parked here on 2026-12-12 so the work is not lost. Reed wants this to become
the beginning of the site's `/stats` page, with more thought given to what is
displayed and how. It is **not site-ready** and nothing on the site links to
it or builds from it.

## What Is Here

`boosters-by-app/` is OB-back's "Boosters by App" report, copied whole on
2026-12-12:

- the pipeline that builds it (`build_data.py`, the SQL against the
  collector's database, read-only; `build_lb.py`, `build_all.py`, the three
  HTML templates; `pfp_many.cjs`, the profile pictures; `render_tabs.cjs`,
  the headless-browser check);
- its own `README.md`, with the run order and the counting rules Reed set;
- `snapshot-2026-12-12.html`, the page exactly as published to
  https://claude.ai/artifact/K4WkL1cmuPQdgNqJ9Gjkz1 that day (2.6 MB, almost
  all of it embedded profile pictures).

**This is a snapshot copy.** The working copy is
`/home/reed/pc20-dev/reports/boosters-by-app/`, which pc20-dev maintains.
The paths in the scripts are absolute to Reed's machine.

## Decisions Waiting For The Stats Page

- **The exclusion list.** This report counts test payments the public site
  hides (the OB-000 practice episode, the LNURL Testing Podcast), by Reed's
  rule for this report, and drops only the 117 fake BoostMeBitch notes of
  2026-11-17. Every published surface on the site applies the whole of
  `excludes.json`; the stats page has to choose.
- **The start date.** Everything counts from 2026-08-03 (Reed's call for this
  report); the site's corpus starts 2024-07-01.
- **Where the numbers come from.** The report reads the collector's SQLite
  file; the site reads D1 through `/api/v1`, server-rendered, per the
  rendering rule. Pictures would be the profile URLs, not embedded copies.
