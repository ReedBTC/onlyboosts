# relay.onlyboosts.social

A strfry relay holding every podcast and music boost OnlyBoosts has indexed, as
originally signed, plus the OnlyBoosts sites' and app's own data. Built
2026-12-13 to replace the relay half of `relay.mynostr.app` on the same VPS;
the data-file half (Caddy serving `*.json` from `/home/deploy-lbboosts`) is
unchanged and still answers at `relay.mynostr.app`.

## What It Accepts

`policy/policy.py` is the authority; its docstring lists the rules and
`test_policy.py` holds them (`python3 relay/test_policy.py`, which also replays
every indexed boost from the collector's database when it is present).

- **Kind 1 is boosts only**: a NIP-73 podcast `i` tag plus a boost signal
  (`t=boost`/`boostagram`/`value4value`, an `amount` tag, or a quoted event,
  which is how Fountain references its zap receipt). The one exception is bug
  reports, which need a `client` tag and that client's bug `t` tag.
- **The collector mostly passes through the policy.** `bots/relay-feed/` feeds
  the relay every 2 minutes, sending only what the site publishes and deleting
  what the site stops publishing. A boost created in the last hour is sent as
  an ordinary `EVENT` over the websocket, so open subscriptions (the site's
  instant feed) get it live; whatever the policy refuses, and everything older,
  goes in by `strfry import` over a forced-command SSH key (`ingest.py`), which
  never runs the plugin and never notifies a subscriber (tested 2026-12-14). NIP-42 cannot do this
  job: strfry 1.1.3 asks for AUTH only when a client publishes its own
  protected (NIP-70) event.
- **Other kinds**: profiles, follows and relay lists (0, 3, 10002), deletions
  (5), PC 2.0 Favorites (10333), app data (30078) under `onlyboosts:` or
  `boostmebitch:` names, and Western Mass Bitcoin classifieds (30402, 10050)
  with `client=westernmassbitcoin`.
- **Zap receipts (9735) signed by the OnlyBoosts bot**, and no one else's: the
  summary receipts its notes quote (`/api/sign-receipt` on the site). Reed,
  2026-12-14: everything of ours that publishes a boost publishes it here; the
  boost bot (`bots/boostbot/`, `HOME_RELAY`) does since that day.
- **Zap receipts (9735) signed by Reed's Lightning address hub** (`HUB_PUBKEY`,
  reed@ and onlyboosts@bitcoinreed.com), one per paid zap, gated by
  `excludes.json` and limited to 120 an hour. A receipt's `description` is the
  whole zap request, so `strfry.conf` allows a tag value of 8192 bytes.
- **NIP-85 Trusted Assertions (30385) signed by the OnlyBoosts stats key**
  (`STATS_PUBKEY`), and no one else's: each show's, item's and artist's Nostr
  figures from `bots/trusted-assertions/`. Reed, 2026-12-25: published here
  only; anyone who wants them connects. The key is
  `npub1n8czrxtad397ljlxfn5ckc6ukl29aw5g3a5tpc2xddt2xnuee9psx8s7c8`
  (`NSEC_ONLYBOOSTS_STATS_ALLTIME`). The bot sends them by `strfry import`
  through `ingest.py import-stats`, which takes that key's 30385s and its kind-5
  withdrawals by `a` tag and nothing else, and fails unless strfry took every
  line; the policy rule is for anyone else's copy arriving over the websocket.
- **Value Playback Receipts (3369)**, ChadF's PC20-Nostr draft
  (`nip-value-playback-events.md`): a listener's record of what an auto boost or
  a stream interval settled, which OnlyBoosts Radio and Boost Me Bitch write.
  It needs a podcast `i` tag (show or item), an `amount` in msats over 0 and an
  `action` of `stream`, `auto` or `boost`, and may carry no `p` tag; 120 an hour
  per key. Reed, 2027-01-01: keep the data even before anything reads it.
  Nothing counts them yet. The draft's other two kinds are taken too (Reed,
  2027-01-01: host everything in the spec): 23369, the live ticker, in the same
  shape, forwarded and never kept past 300 s, 720 an hour per key; and 33369,
  the running total, whose `d` is the podcast id it totals (a show, item or
  artist), with a podcast `i` tag and an `amount`, no `p` tag, 120 an hour.
  The collector copies everyone's 3369s and 33369s from the relays Boost Me
  Bitch writes to (`bots/global-boost-scan/playback.py`, hourly;
  `playback.DRY_RUN` holds the send).
- **`excludes.json` applies**, matched the way the collector matches it.

## Known Gap

13 indexed boosts are not on the relay: each carries a `p` tag that is not a
64-character hex pubkey, and strfry refuses such events. They are signed, so
they cannot be repaired.

## Layout On The VPS

`ssh relay-vps` (reed@199.119.137.69). Everything lives in `~/strfry`, a Docker
Compose project shared with the old relay and Caddy:

| Path | What |
|---|---|
| `docker-compose.yaml` | service `onlyboosts-relay`, container `strfry-onlyboosts`, no published port |
| `Caddyfile` | the `relay.onlyboosts.social` block proxies to `onlyboosts-relay:7777` |
| `onlyboosts/strfry.conf` | copy of `relay/strfry.conf` |
| `onlyboosts/policy/` | `policy.py` and `excludes.json`, mounted read-only as a directory; the feed replaces `excludes.json` when the repo's changes |
| `onlyboosts/db/` | the LMDB database |
| `onlyboosts/ingest.py` | copy of `relay/ingest.py`, the forced command for ai71's feed key (`~/.ssh/authorized_keys`, `restrict,command=…`) |

Backups are pulled nightly to ai71 (`bots/relay-feed/`); nothing is kept on the
VPS. The old relay's public port 7777 was closed on 2026-12-14 (its `ports:`
block removed; `docker-compose.yaml.bak-port` is the copy from before), after
a 20-minute sample saw only Caddy connected; it is reached through Caddy alone.

The image `onlyboosts/strfry:1.1.3` is built from `relay/Dockerfile` on ai71
(the VPS has one core and 1 GB, too little to compile strfry) and copied over:

```
docker build -t onlyboosts/strfry:1.1.3 relay/
docker save onlyboosts/strfry:1.1.3 | gzip -1 | ssh relay-vps 'gunzip | docker load'
```

## blossom.onlyboosts.social

A Blossom server on the same VPS, for Reed's personal site published as an
nsite (Reed, 2026-12-18), and the feedback page's voice notes. It is not part of the relay and the relay carries
none of the nsite's events; the manifest and server list go to ordinary relays.

- **Software**: `ghcr.io/hzrd149/blossom-server:6.5.0`, pinned by digest in
  `docker-compose.yaml` (service `blossom`, container `blossom-onlyboosts`, no
  published port; Caddy proxies `blossom.onlyboosts.social` to `blossom:3000`).
- **Who may upload**: `blossom/config.yml` has `upload.requirePubkeyInRule: true`
  and two storage rules, first match wins; nothing expires. Reed's key, any
  type. Since 2026-12-18 (Reed's go) also `audio/*` from the 12 members invited
  to the `/feedback` page's voice notes: everyone who has boosted from
  OnlyBoosts (`client_id` onlyboosts), less Reed and the bot. Widening that
  group is one line per hex key in that rule, then `docker compose restart
  blossom`. Anyone else gets 401, `X-Reason: Pubkey not authorized by any
  storage rule`. The type checked is the uploader's own `Content-Type`.
  Mirror, list, media, reports and the landing page are off. Uploads are capped
  at 50 MB, both there and in Caddy's `request_body`; the cap is global, since
  a rule has no size of its own.
- **A hard 256 MB memory limit** (`mem_limit`, no swap), so it can never starve
  the relay on a 961 MB box with no swap. It idles near 120 MB.
- **Data** in `~/strfry/blossom/data` (blobs plus a SQLite index, root-owned),
  pulled nightly to ai71 as `blossom-<day>.tar.gz` by the relay backup
  (`ingest.py blossom-export`).
- **DNS**: `blossom.onlyboosts.social` is a DNS-only A record to 199.119.137.69,
  like the relay's; Caddy issues its certificate once that resolves.

## Changing Things

- **The policy**: `scp -p relay/policy/policy.py relay-vps:strfry/onlyboosts/policy/`
  (`STATS_PUBKEY` is in both it and `ingest.py`; `test_policy.py` holds them equal);
  the same for `ingest.py` into `strfry/onlyboosts/`.
  strfry reloads the plugin when its mtime changes; no restart.
- **The config**: copy `strfry.conf` over, then
  `ssh relay-vps 'cd ~/strfry && docker compose restart onlyboosts-relay'`.
- **The Caddyfile is mounted as a single file**, so overwrite it in place
  (`cat new > Caddyfile`), never with a tool that replaces the file, or the
  container keeps reading the old one. Then
  `docker exec strfry-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`.
- **A bulk load** bypasses the policy entirely (`strfry import` does not run
  plugins), so filter what goes in yourself:
  `… | ssh relay-vps 'docker exec -i strfry-onlyboosts strfry import'`.

## Syncing Everything

```
strfry sync wss://relay.onlyboosts.social --dir down
```

Measured from ai71 on 2026-12-13: 45,694 events in 45 seconds.
