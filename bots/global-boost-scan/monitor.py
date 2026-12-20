"""The boost monitor: look for boosts that real boosters do not produce, and
report them. It never hides anything.

Reed, 2026-12-19, after the ITDV App's test build published 28 boosts from
throwaway keys on one episode (excluded by hand the day before): "at least get
a spam report ... I don't know if I'm ready to let these spam filters
automatically filter stuff out." So each incident becomes one GitHub issue in
the private ReedBTC/onlyboosts-alerts repo (the github agent's poller picks up
every issue opened under ReedBTC within 30 minutes), and an exclusion stays his
call through excludes.json.

⚠️ WHAT MATTERS IS FAKE SATS, NOT THE WORD "TEST" (Reed, 2026-12-19). A real
payment whose message says "test" is a real boost and stays. For most apps a
note is only the app's word that it paid; the one evidence the index holds is
`amount_source`: 'zap_receipt' is a figure read off a quoted zap receipt,
anything else the note's own claim. Every report gives that breakdown so the
call can be made on it. Nothing app-labelled as a test is hidden either, until
an official tag exists.

Rule (backtested over the whole index before it went in):

- `burner_key` (Reed, 2026-12-20, replacing an 8-in-3h burst rule he rejected:
  "You don't need 8 of those. You just need 1"): a boost from a key that is
  new to the index (its first boost no more than LOOKBACK before this one),
  that has no Nostr profile once we have looked (a `profiles` row with no name
  or display name, or an `enrich_failed` profile miss; a key not yet looked up
  waits for the next tick), and whose sats no zap receipt backs. A real payment
  is fine whatever it says (Reed), so a receipt clears it. Backtest 2026-12-20
  over every boost since 2024-07-01: 13 app-days, all tests or fakes (the
  Kurtisdrums and ChadF test keys of Sep and Oct 2025, BMB's 3 launch tests and
  its 117-key burst claiming 360 billion sats, Boostr's rendering test, ITDV's
  28), plus two stray single boosts and one Helipad note. A new member on
  Fountain, OnlyBoosts or LB has a profile or a receipt and is never flagged.
  Burner boosts on one show no more than FOLD apart are one incident.

An incident is recorded in `monitor_incidents` and reported once; a later
boost that extends it (same show, within FOLD of its last boost) is folded in
without a second issue. The github agent sees an issue's open and close but not
a later comment, so everything goes in the body, each boost on its own line
with its note id. Excluded and duplicate boosts take no part: an excluded one is
already handled.
"""
import json
import os
import pwd
import subprocess
import time

import db
from nostr_utils import event_id_to_nevent, hex_to_npub

ALERT_REPO = "ReedBTC/onlyboosts-alerts"
LABEL = "boost-monitor"
SITE = "https://onlyboosts.social"
RULE = "burner_key"
FOLD = 3 * 3600          # burner boosts on one show this close together are one incident
LOOKBACK = 48 * 3600     # how far back each tick looks, and how long a key counts as new
VIEWER = "https://njump.me/"


def burner_boosts(conn, now, lookback=LOOKBACK, fold=FOLD):
    """[[row, ...], ...]: each a run of burner-key boosts on one show, consecutive
    boosts at most `fold` apart, created in the last `lookback`. A key's first
    boost is over every non-duplicate boost, excluded ones too: a burner is a
    burner whether or not its note was taken down."""
    eg = db.effective_guid("b")
    rows = conn.execute(f"""
        WITH k AS (SELECT booster_pubkey, MIN(created_at) first_ts FROM boosts
                   WHERE dup_of IS NULL GROUP BY booster_pubkey)
        SELECT b.event_id, b.booster_pubkey, b.created_at, b.sats, b.message,
               b.amount_source, b.client_id, b.item_guid, {eg} AS guid
        FROM boosts b JOIN k ON k.booster_pubkey = b.booster_pubkey
        WHERE b.created_at >= ? AND b.created_at <= k.first_ts + ?
          AND b.dup_of IS NULL AND {db.not_excluded('b')} AND {eg} IS NOT NULL
          AND COALESCE(b.amount_source, '') <> 'zap_receipt'
          AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.pubkey = b.booster_pubkey
                          AND (COALESCE(p.name, '') <> '' OR COALESCE(p.display_name, '') <> ''))
          AND (EXISTS (SELECT 1 FROM profiles p WHERE p.pubkey = b.booster_pubkey)
               OR EXISTS (SELECT 1 FROM enrich_failed f WHERE f.kind = 'profile'
                          AND f.id = b.booster_pubkey))
        ORDER BY guid, b.created_at""", (now - lookback, lookback)).fetchall()
    by = {}
    for r in rows:
        by.setdefault(r["guid"], []).append(r)
    out = []
    for lst in by.values():
        run = [lst[0]]
        for r in lst[1:]:
            if r["created_at"] - run[-1]["created_at"] <= fold:
                run.append(r)
            else:
                out.append(run)
                run = [r]
        out.append(run)
    return out


def _known(conn, guid, start, fold=FOLD):
    """The stored incident this run continues, if any."""
    return conn.execute(
        "SELECT * FROM monitor_incidents WHERE rule=? AND podcast_guid=? "
        "AND last_ts >= ? ORDER BY opened_at DESC LIMIT 1",
        (RULE, guid, start - fold)).fetchone()


def _bech(fn, *hexes):
    """NIP-19 form of a hex id, or None where it is not one (fixtures, odd rows)."""
    try:
        return fn(*hexes)
    except Exception:
        return None


def _title(conn, table, key_col, key):
    r = conn.execute(f"SELECT title FROM {table} WHERE {key_col}=?", (key,)).fetchone()
    return (r[0] if r else None) or key


MAX_LINES = 150          # boost lines in one issue; GitHub caps a body at 65,536 characters


def report(conn, run):
    """(title, body) for one incident, every detail in the body: one line per
    boost with its note id (Reed: "if we have the note ID, we'll be able to look
    all this stuff up"), and the show's and each episode's guid beside its title."""
    guid = run[0]["guid"]
    show = _title(conn, "shows", "podcast_guid", guid)
    t0, t1 = run[0]["created_at"], run[-1]["created_at"]
    fmt = lambda t: time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(t))  # noqa: E731
    sats = sum(r["sats"] or 0 for r in run)
    src, clients, items = {}, {}, {}
    whole = 0      # boosts on the show or album itself, no episode named
    for r in run:
        k = r["amount_source"] or "unknown"
        src[k] = src.get(k, 0) + 1
        k = r["client_id"] or "unknown"
        clients[k] = clients.get(k, 0) + 1
        if r["item_guid"]:
            items[r["item_guid"]] = items.get(r["item_guid"], 0) + 1
        else:
            whole += 1
    titles = {i: _title(conn, "episodes", "item_guid", i) for i in items}
    n = len(run)
    lines = [
        f"**{n} boost{'s' if n != 1 else ''} on {show}** (`{guid}`) from "
        f"{'keys' if n != 1 else 'a key'} new to the index with no Nostr profile, "
        f"between {fmt(t0)} and {fmt(t1)}; {sats:,} sats claimed.",
        "",
        "Nothing has been hidden. To take these down, tell OB-back; an exclusion goes "
        "through `excludes.json` with a reason.",
        "",
        "## Sats Evidence",
        "No zap receipt backs any of these; each figure is the note's own claim "
        f"({', '.join(f'{k}: {v}' for k, v in sorted(src.items()))}).",
        "",
        "## Boosts",
        "Time, note (opens in a Nostr viewer), hex id, booster, sats, app, where, message.",
        "",
    ]
    for r in run[:MAX_LINES]:
        nev = _bech(event_id_to_nevent, r["event_id"], r["booster_pubkey"])
        note = f"[{nev[:20]}…]({VIEWER}{nev})" if nev else "(no nevent)"
        who = _bech(hex_to_npub, r["booster_pubkey"]) or r["booster_pubkey"]
        where = (f"{titles[r['item_guid']]} (`{r['item_guid']}`)" if r["item_guid"]
                 else "the show itself")
        msg = (r["message"] or "").strip().replace("\n", " ").replace("`", "'")[:100] or "(none)"
        lines.append(f"- {fmt(r['created_at'])} · {note} · `{r['event_id']}` · `{who}` · "
                     f"{r['sats'] or 0:,} sats · {r['client_id'] or 'unknown'} · {where} · {msg!r}")
    if n > MAX_LINES:
        lines += ["", f"{n - MAX_LINES} more, ids only:", "", "```",
                  *(r["event_id"] for r in run[MAX_LINES:]), "```"]
    lines += ["", "## Where", f"- Show: [{show}]({SITE}/show/{guid}) `{guid}`"]
    for item, c in sorted(items.items(), key=lambda x: -x[1]):
        lines.append(f"- Episode: [{titles[item]}]({SITE}/episode/{item}) `{item}` ({c})")
    if whole:
        lines.append(f"- The show or album itself, no episode named ({whole})")
    lines += ["", "## Apps", *(f"- {k}: {v}" for k, v in sorted(clients.items(), key=lambda x: -x[1])),
              "", f"Rule `{RULE}`: a boost from a key new to the index, with no Nostr profile, "
              "that no zap receipt backs; boosts on one show within "
              f"{FOLD // 3600}h are one issue. Opened by the OnlyBoosts collector "
              "(bots/global-boost-scan/monitor.py)."]
    title = f"[boost-monitor] {n} burner-key boost{'s' if n != 1 else ''} on {show} ({fmt(t0)[:10]})"
    return title[:200], "\n".join(lines)


def open_issue(title, body):
    """One issue in ALERT_REPO; returns its URL. gh needs HOME for its
    file-based token, which a systemd unit does not set for User= alone."""
    env = {**os.environ, "HOME": os.environ.get("HOME") or pwd.getpwuid(os.getuid()).pw_dir}
    out = subprocess.run(["gh", "issue", "create", "-R", ALERT_REPO, "--title", title,
                          "--label", LABEL, "--body-file", "-"],
                         input=body, capture_output=True, text=True, env=env, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(out.stderr.strip() or f"gh exited {out.returncode}")
    return out.stdout.strip().splitlines()[-1]


def run(conn, now=None, dry_run=False, opener=open_issue, log=print):
    """One pass. Returns the number of new incidents."""
    now = now or int(time.time())
    new = 0
    for burst in burner_boosts(conn, now):
        guid, t0, t1 = burst[0]["guid"], burst[0]["created_at"], burst[-1]["created_at"]
        ids = [r["event_id"] for r in burst]
        known = _known(conn, guid, t0)
        if known:
            seen = set(json.loads(known["event_ids"]))
            if not set(ids) <= seen and not dry_run:
                conn.execute("UPDATE monitor_incidents SET last_ts=?, event_ids=? WHERE id=?",
                             (max(t1, known["last_ts"]), json.dumps(sorted(seen | set(ids))), known["id"]))
                conn.commit()
            continue
        title, body = report(conn, burst)
        if dry_run:
            log(f"  [dry-run] would open: {title}")
            new += 1
            continue
        try:
            url = opener(title, body)
        except Exception as e:     # reported next tick; the tick itself goes on
            log(f"  [warn] boost monitor could not open an issue: {e}")
            continue
        conn.execute("INSERT INTO monitor_incidents (rule, podcast_guid, first_ts, last_ts, "
                     "event_ids, issue_url, opened_at) VALUES (?,?,?,?,?,?,?)",
                     (RULE, guid, t0, t1, json.dumps(sorted(ids)), url, now))
        conn.commit()
        log(f"  boost monitor: {title} → {url}")
        new += 1
    return new
