# Signed Stats (NIP-85 Trusted Assertions)

The site side of the all-time stats OnlyBoosts publishes as NIP-85 kind 30385
events. The publisher is OB-back's collector (`bots/trusted-assertions/`, merged to main
2026-12-27 as 3c4f2cd7 with DRY_RUN on); this file records what the website owes it.

## The Decisions

Reed, 2026-12-25, in OB-back's tab:

- **One relay**: `wss://relay.onlyboosts.social`, whose policy admits a 30385
  from the stats key only. Only the key's kind 0 goes to other relays.
- **Three figures, the site's order**: `boost_amount`, `boost_cnt`,
  `booster_cnt` (sats, boosts, boosters). All time. **No rank** ("skip chart
  rank for now; if there's demand later, maybe").
- **Subjects**: `podcast:guid`, `podcast:item:guid`, `podcast:publisher:guid`,
  every one whose feed is not dead (our read answers 404/410 and Podcast Index
  has no good fetch in 180 days or does not list it). A nameless feed is still
  published; a guid no index resolves to a feed is not.
- **Refresh and withdrawal** (the bot as merged, 3c4f2cd7): republished only
  when a subject's figures change, checked at most hourly on the collector's
  tick; a subject that stops being one (an exclusion, a merge, a dead feed) is
  withdrawn with one kind 5 whose `a` tags name each `30385:<pubkey>:<d>`.
- **Framing**: a service. We count and sign; an app reads our figures instead of
  counting. The signature says the figures are ours, not that they are right;
  the notes are public and anyone can recount.

## The Key

| | |
|---|---|
| Name | OnlyBoosts All-Time Stats |
| npub | `npub1n8czrxtad397ljlxfn5ckc6ukl29aw5g3a5tpc2xddt2xnuee9psx8s7c8` |
| hex | `99f021997d6c4befcbe64ce98b635cb7d45eba888f68b0e1466b56a34f99c943` |
| NIP-05 | `stats-alltime@onlyboosts.social` (`.well-known/nostr.json`) |
| Secret | `NSEC_ONLYBOOSTS_STATS_ALLTIME` in credentials.env on ai71; never in Cloudflare |

One key per algorithm: a windowed set, if one is ever published, gets its own
key and its own NIP-05 name, so a reader's trust in one says nothing about the
other. The NIP-05 relay hint is our relay alone, since that is where the
assertions are.

## What The Site Carries

- The `stats-alltime` name and relay hint in `.well-known/nostr.json`.
- `/about#signed-stats`, the reader-facing account. Its copy is in
  `docs/about-and-faq-source.md`.
- Nothing reads the assertions back: the site's own figures come from D1, and
  relay reads would not save D1 reads (they are per-guid lookups, already the
  cheapest kind).

**Ship order**: the NIP-05 should be live before the kind 0 names it, and the
About section should not describe events that are not yet on the relay. Merge
this branch when OB-back is ready to publish, on Reed's go.
