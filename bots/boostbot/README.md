# OB Boostbot (Box)

Publishes the boosts nobody else published, for any feed that pays
`onlyboosts@getalby.com`. A podcast that puts the address in its value block, at
any share, gets its otherwise-unshared boosts on Nostr; the OnlyBoosts Social
Hour is the first (100% while the hosts talk, 1% during a song). Reed's design,
2026-11-22. The notes are signed by OB Boostbot (`npub182r6…`), the key the
site's edge signer uses for boosts made on onlyboosts.social, and take that
note's shape (`buildExternalNoteTemplate` in
`login-widget/src/lib/externalBoostagram.js`; keep the two in step).

**Status: live since 2026-11-22** on `onlyboosts-boostbot.timer`, every 2
minutes since 2026-12-02 (`systemd/`, copied to `/etc/systemd/system/`). A boost
with no note of its own is held 5 minutes (`coverage.py`, HOLD_WINDOW_SEC).

## Files

| File | What |
|---|---|
| `onlyboosts_boostbot.py` | the bot: hub, gates, note, publish |
| `feed.py` | a feed's guid, episodes, value time splits, and an address's share at a moment |
| `boostagram.py` | one shape for a keysend TLV and an `x-rss-payment` descriptor |
| `coverage.py` | skip / hold / claim / untagged, ported from LB's `onlyboosts_coverage.py` at 9ed7fc1 |
| `test_boostbot.py` | fixtures built from OB-000's real splits; no network |

State, all gitignored: `state_published.json` (payment hash → note or "covered";
the dedupe gate, written after every decision), `state_pending.json` (signed
notes no relay has accepted yet), `state_deferred.json`, `last_seen.txt`,
`state_songs.json` (another app's note → the song its boost was made during;
the collector's split_credit reads it), `dry-run/`.

## Assumptions

- **The wallet is Alby Hub app 55**, `onlyboosts@getalby.com` (Reed, 2026-11-22).
  It also receives site donations and the site's own boost legs, so the wallet
  alone does not make a payment a boost.
- **A boost names its feed.** The bot resolves the guid or Podcast Index id (the
  boostagram's URL only when the index does not know the feed), fetches the feed
  itself, and requires that every signal agrees with it and that some value
  block in it pays `onlyboosts@getalby.com`. A title is never a signal. A BOLT11
  boost carries its boostagram behind the memo URL (`x-rss-payment`; Fountain
  serves it on every `?payment=` link, measured 2026-11-22). A descriptor or feed
  that will not load is retried for 24 hours, then dropped, never guessed.
- **A total is believed only when it adds up**: the sats that landed must match
  the feed's share for `onlyboosts@getalby.com` at the moment played, time splits
  included.

## What It Publishes

| Decision | When | Note |
|---|---|---|
| skip | another note covers the boost (the index, or the relays at the last look) | none |
| excluded | the show, episode, song or sender is on the site's `excludes.json` (any guid slot, as the collector matches) | none; a list that will not parse stops the run |
| hold | too early to tell (5 min) | none yet |
| claim | nobody covered it, amount verified | with `t` tags and `amount`: the index counts it |
| untagged | nobody covered it, amount not verified | for readers only; no index counts it. The figure is what landed; at 5 sats or less the line reads "⚡Boosted 📱 via <app>" (Reed) |

**The note's shape is the site's streamlined format** (Reed, 2026-12-28): blocks
parted by a blank line, an empty block left out.

```
⚡Boosted <n> sats 📱 via <the donor's app>

👤 From <name or nostr:npub…>

<the message, plain>
<its GIF, on its own line>

🎵 <song> - <artist>          (during a song only)
https://onlyboosts.social/episode/<item guid>
```

No banner, no "Just", no 🎙️ line: the link's preview names the show and the
episode. The link is the show's page for a boost on the show, and rides as an
`r` tag after `client`. A message of "undefined" (Fountain) is no message; a GIF
and the message share the message's 300 bytes.

**Our own key is evidence.** The site's edge signer publishes as OB Boostbot too,
and that note is the payment's note; LB's copy excluded its own key, which here
would double every site boost that pays `onlyboosts@getalby.com`.

**A boost during a song names the song** (Reed, 2026-12-02), in the site's and
Boost Me Bitch's shape: show and episode pairs with `k` tags, then the song's
`podcast:guid` and `podcast:item:guid` last with no `k`, plus a `🎵 <title>`
line from the remoteItem's title, else Podcast Index's for that song. The
collector's split_credit then credits song and host by the window's percentage.
The boost's position decides it, claim or untagged: this wallet's leg can't show
whether the song's leg landed, and an untagged note is counted nowhere. A remote
item the feed doesn't list names the show alone. When the show's whole share
landed during a song (the app paid only the show's block), it is a verified boost
to the show and names no song: the money shows the song got nothing. A boost
another app's note covers gets the same reading: Fountain's note names the episode
alone, so the bot records the covering note and the song in `state_songs.json`
and the collector credits it (split_credit's `wallet` method). `--songs-since ISO`
re-reads past covered payments to fill that file in, and publishes nothing. The duplicate check searches the
song playing at that boost either way, because a donor's app may file its own
note under it.

## Publishing

A note is recorded as published only when a relay answered `OK` true for its id
(`publish_to_nostr` returns None otherwise, since 2026-11-22). The signed note is
saved before it is sent, and one no relay accepted is re-sent next run with the
same `created_at`: the same event id, never a second note.

## Before Going Live

1. Reed copies the site's `BOOSTBOT_NSEC` into `~/.config/nostr-bots/credentials.env`
   as `NSEC_ONLYBOOSTS_BOT`. The bot refuses any key whose pubkey is not OB
   Boostbot's.
2. A dry run against the real hub. Since StartOS 0.4 (2026-11-22) the hub is
   `https://custom-gnats.local:51818`. Restarting LND restarts the hub, which comes
   back locked: every read answers 401 until Reed unlocks it, and that is not a
   rotated token. The bot exits without advancing `last_seen`, so nothing is lost.
3. Reed's go: `DRY_RUN = False` and a timer. Boostr comes out of the Social Hour's
   value block the same day.

## Running

```sh
python3 test_boostbot.py
python3 onlyboosts_boostbot.py                       # dry run against the hub
python3 onlyboosts_boostbot.py --fixture txs.json    # dry run over saved transactions
```
