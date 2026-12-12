# Boosters by App

The report published at https://claude.ai/artifact/K4WkL1cmuPQdgNqJ9Gjkz1 (shared by link; viewers see a republish live).
For each app that publishes boosts to Nostr it lists every npub that boosted from it, the top ten, the npubs with exactly one boost, and boosts per week. Tabs: All Apps, OnlyBoosts, BoostMeBitch (with BoostMeBuddy), Local Bitcoiners, Fountain, Bullish Boosts, and Other Apps.

## Running It

From this directory, with the directory as the one argument everywhere:

```
python3 build_data.py "$PWD"
node pfp_many.cjs "$PWD/pfps_all.json" "$PWD"/{ob2,bmb,lb,fountain,bullish,other}.json
python3 build_lb.py "$PWD"
python3 build_all.py "$PWD"
node render_tabs.cjs "$PWD/boosters-by-app.html" "$PWD/tabs"
```

The last step opens the page in headless Chromium and prints one line per tab and colour scheme. Every line must say `visible true`, and no `pageerror` or `console` line may appear. Run it before every publish: a script error blanked this page twice on 2026-12-12, and only a real browser catches it.

Then publish `boosters-by-app.html` to the artifact URL above (from a new session: read it first, then publish with `url`).

## What It Reads

- **The OnlyBoosts collector database**, `/home/reed/onlyboosts/bots/global-boost-scan/data/onlyboosts.db`, opened read-only (`mode=ro`). **Never write to it**, never run anything from that repo, and ask OB-back (the `~/onlyboosts` agent) about schema questions. Its timers write to it every 2 minutes.
- **`/home/reed/onlyboosts/excludes.json`**, for the ids of the 117 fake BoostMeBitch test notes.
- **Profile pictures**, fetched from each booster's own host, one at a time per host, shrunk to 160px WebP and cached in `pfps_all.json` by pubkey. The artifact sandbox blocks outside images, so they are embedded.
- **Libraries borrowed from other projects:** `sharp` from `/home/reed/sites/bmb/node_modules`, Playwright from `/home/reed/smoke/node_modules`. Install your own if those move.

## The Counting Rules (Reed's, 2026-12-12)

- **Everything counts from 2026-08-03.**
- **Test payments count.** The OB-000 practice episode and ChadF's LNURL Testing Podcast are hidden on the public site, but they were real payments.
- **The 117 BoostMeBitch end-to-end test notes of 2026-11-17 do not count.** They were signed by one-time keys, no sats moved, and 36 claim 9,999,999,999 sats.
- **Duplicates do not count** (`dup_of`, the collector's duplicate filter).
- **A boost counts toward an npub** when the booster's own key signed it and it names the app as its client (`client_id`).
- **Notes an app publishes from its own account** are counted in the totals and charts but credited to nobody: BoostMeBitch's account, the Local Bitcoiners show account (website boosts only), and the OnlyBoosts bot (anonymous site boosts only). Some name a donor in their text; that name is never credited, because nothing verifies it.
- **The OnlyBoosts Boostbot and the LB show account also relay boosts made in other apps** (they name the app as `via`). Those were not sent from the site and are left out.
- **The app list is `APP_CLIENTS`** in `/home/reed/onlyboosts/functions/_shared/year-charts.js`, plus Fountain. A new app there gets a tab or joins Other Apps.

## Known Gaps

- A boost that never produced a Nostr note cannot be counted.
- Around 46 boosters' pictures fail (dead links, hosts that refuse). Those boosters show an initial.
- The page is about 2.6 MB, mostly Fountain's 496 pictures.
