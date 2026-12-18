# relay-feed

Keeps relay.onlyboosts.social in step with the collector's index, and backs
both relays up to this box. The module docstring of `onlyboosts_relay_feed.py`
has the rules; `python3 bots/relay-feed/test_relay_feed.py` holds them.

| Unit | Cadence | What |
|---|---|---|
| `onlyboosts-relay-feed` | every 2 min | new boosts in (the last hour's live over the websocket, the rest by import), newly excluded boosts out, `excludes.json` when it changes |
| `onlyboosts-relay-backup` | daily 07:15 UTC | both relays' exports and Blossom's data (`blossom-<date>.tar.gz`) to `~/backups/relay-onlyboosts/`, 14 days kept |

It reads `bots/global-boost-scan/data/onlyboosts.db` read-only, outside the
pipeline lock, so a VPS outage never holds up the collector. A no-change run
costs one query and no SSH.

## The Key

`ssh relay-ingest <verb>` (`~/.ssh/config`) uses
`~/.ssh/relay_onlyboosts_ingest_ed25519`, which the VPS accepts only as a
forced command, `relay/ingest.py`. Its verbs are `import`, `delete`,
`excludes`, `export` and `export-old`; anything else is refused.

## State

`state.json` (gitignored) holds the rowid watermark, the set of excluded ids
already applied to the relay, the hash of the last `excludes.json` pushed and
the time of the last successful run. It was bootstrapped on 2026-12-13 at
rowid 45965, the last row of the original bulk load, with an empty excluded
set, so the first run sent a delete for all 284 excluded ids (none were on the
relay).

To rebuild it from nothing, write
`{"rowid": 0, "excluded": [], "excludes_sha": ""}`: the next run re-sends
every public boost (strfry counts them as duplicates) and deletes every
excluded one.

## Restoring

```
zcat ~/backups/relay-onlyboosts/onlyboosts-<date>.jsonl.gz | ssh relay-vps 'docker exec -i strfry-onlyboosts /app/strfry import'
```

The `relay-ingest` key's `import` takes kind 1 only, so a full restore goes
through the admin login.
