#!/usr/bin/env python3
"""Value Playback Receipts (kind 3369, ChadF's PC20-Nostr draft,
nip-value-playback-events.md) and their running totals (kind 33369), collected
and kept on relay.onlyboosts.social.

A 3369 is a listener's record of sats an unattended payment settled: a stream
interval or an auto boost. Boost Me Bitch writes them (since 2026-12-11) and
OnlyBoosts Radio will. A 33369 is one author's running total for one feed,
item or artist (its `d`), replaced by each newer one. Reed, 2027-01-01:
collect what is out there; nothing reads or counts them yet, and having the
data on our relay is the point. The draft's 23369 is a live ticker, never
stored by any relay, so there is nothing to collect.

**What is read.** Kinds 3369 and 33369 from PLAYBACK_RELAYS, every author, about hourly
(READ_EVERY), paged back by `until` to the watermark (the newest `created_at`
held, less OVERLAP). `query_relay` verifies each event's id and signature.

**What is kept.** Each receipt the relay's write policy would take
(`relay/policy/policy.py` classify(), the one definition of the shape: a
podcast `i` tag, an `amount` over 0, no `p` tag; a 3369's `action` stream,
auto or boost; a 33369's `d` the podcast id it totals), as originally signed,
in `playback_receipts`.

**What reaches D1.** Each receipt the relay would hold, parsed (no raw JSON:
the relay and the local table keep the signed event), in D1's
`playback_receipts`: not an excluded one, and of a 33369 only the newest per
author and `d`. A row that becomes excluded or superseded after it landed is
deleted. Nothing on the site reads the table yet (Reed, 2027-01-01: "we still
want the data").

**What reaches the relay.** Each kept receipt not already there goes to
relay.onlyboosts.social as an ordinary EVENT, so the write policy is the one
gate (signature, excludes.json, 120 an hour per key, 600 per address), at most
SEND_MAX a run. OK true or `duplicate:` is done; `blocked:` or `invalid:` is a
refusal, kept as such and never resent; anything else (a rate limit, a dead
socket) is retried next run. A receipt excludes.json names is not sent, and is
looked at again each run, so a removal from the list lets it go out. One the
relay already holds (read from it) is never sent, nor a 33369 that a newer one
from the same author for the same `d` has replaced (`superseded`).

**Known gap.** A receipt already on the relay is not deleted from it when
excludes.json later lists its show or its author (D1's copy is, on the next
hourly read); the relay feed does that for boosts only.

DRY_RUN holds the send (new bots start with it on); reading and storing run.
"""

import importlib.util
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import websocket

from collector_common import query_relay

KIND = 3369
SUMMARY_KIND = 33369
KINDS = [KIND, SUMMARY_KIND]
KEPT = ("playback", "summary")       # the policy's classes for the two
_DIGITS = re.compile(r"[0-9]+")      # str.isdigit() is True for "²"
HOME_RELAY = "wss://relay.onlyboosts.social"
#: Boost Me Bitch publishes to its DEFAULT_RELAYS (lib/nostr/relays.ts) less
#: relay.damus.io, which nothing here reads; OnlyBoosts Radio to ours.
PLAYBACK_RELAYS = [
    HOME_RELAY,
    "wss://relay.primal.net",
    "wss://nos.lol",
    "wss://relay.fountain.fm",
]

#: Off since 2027-01-01 (Reed: "we should be pulling this stuff into our relay
#: and into the database, into the D1").
DRY_RUN = False

READ_EVERY = 3300             # hourly, with slack for a slow tick
READ_META = "playback_read_at"
OVERLAP = 86400               # re-read a day behind the newest held
PAGE = 500
MAX_PAGES = 40
SEND_MAX = 100                # under the policy's 120 an hour per key
OK_WAIT = 10

POLICY_PATH = Path(__file__).resolve().parents[2] / "relay" / "policy" / "policy.py"
EXCLUDES_PATH = Path(__file__).resolve().parents[2] / "excludes.json"

LOCAL_DDL = """
CREATE TABLE IF NOT EXISTS playback_receipts (
    id          TEXT PRIMARY KEY,
    kind        INTEGER NOT NULL,   -- 3369 or 33369
    pubkey      TEXT NOT NULL,
    d           TEXT,               -- a 33369's `d`, the podcast id it totals
    created_at  INTEGER NOT NULL,
    action      TEXT,
    amount_msat INTEGER,
    app         TEXT,
    raw_json    TEXT NOT NULL,      -- as originally signed
    first_seen  INTEGER NOT NULL,
    relay       TEXT,               -- NULL pending; on-relay, ok, duplicate, excluded, superseded, refused: <msg>
    relay_at    INTEGER,
    d1_at       INTEGER             -- when it landed in D1; NULL if not there
)"""

#: Created on first push, so the merge is the deploy; d1/schema.sql carries the
#: same DDL for a rebuild.
D1_DDL = [
    "CREATE TABLE IF NOT EXISTS playback_receipts (id TEXT PRIMARY KEY, kind INTEGER NOT NULL, "
    "pubkey TEXT NOT NULL, d TEXT, feed_guid TEXT, item_guid TEXT, publisher_guid TEXT, action TEXT, "
    "amount_msat INTEGER NOT NULL, start_at INTEGER, end_at INTEGER, position INTEGER, session TEXT, "
    "app TEXT, created_at INTEGER NOT NULL);",
    "CREATE INDEX IF NOT EXISTS idx_playback_feed ON playback_receipts(feed_guid);",
    "CREATE INDEX IF NOT EXISTS idx_playback_item ON playback_receipts(item_guid);",
    "CREATE INDEX IF NOT EXISTS idx_playback_pubkey ON playback_receipts(pubkey);",
]
D1_BATCH = 200


def ensure(conn):
    conn.execute(LOCAL_DDL)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_playback_created ON playback_receipts(created_at)")


def load_policy():
    spec = importlib.util.spec_from_file_location("relay_policy", POLICY_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def is_receipt(policy, ev):
    """One event in a read never stops the read (the policy raising on one
    meant every tick re-read and failed on it)."""
    try:
        return ev.get("kind") in KINDS and policy.classify(ev)[0] in KEPT
    except Exception:
        return False


def due(conn, now, get_meta):
    try:
        last = int(get_meta(conn, READ_META, "0") or 0)
    except ValueError:
        last = 0
    return now - last >= READ_EVERY


def newest_held(conn):
    ensure(conn)
    row = conn.execute("SELECT MAX(created_at) FROM playback_receipts").fetchone()
    return row[0] if row and row[0] else None


# ── reading ───────────────────────────────────────────────────────────────────
def read_relay(relay, since, query=query_relay):
    """Every 3369 and 33369 on one relay at or after `since` (None: all), paged by `until`."""
    got, until = {}, None
    for _ in range(MAX_PAGES):
        filt = {"kinds": KINDS, "limit": PAGE}
        if since:
            filt["since"] = since
        if until:
            filt["until"] = until
        page = query(relay, filt, max_wall_seconds=45)
        fresh = [e for e in page if e["id"] not in got]
        for e in page:
            got[e["id"]] = e
        if len(page) < PAGE or not fresh:
            break
        until = min(e["created_at"] for e in page)   # inclusive: a shared second is not lost
    return list(got.values())


def read_relays(since, relays=None, query=query_relay):
    """({id: event}, {id: True if on our relay}, {relay: count})."""
    relays = relays or PLAYBACK_RELAYS
    with ThreadPoolExecutor(max_workers=len(relays)) as ex:
        pages = list(ex.map(lambda r: read_relay(r, since, query), relays))
    events, on_home = {}, set()
    for relay, page in zip(relays, pages):
        for e in page:
            events.setdefault(e["id"], e)
            if relay == HOME_RELAY:
                on_home.add(e["id"])
    return events, on_home, {r: len(p) for r, p in zip(relays, pages)}


def _tag(ev, name):
    for t in ev.get("tags") or []:
        if isinstance(t, list) and len(t) >= 2 and t[0] == name and isinstance(t[1], str):
            return t[1]
    return None


def store(conn, events, on_home, policy, now):
    """Insert the receipts not yet held. Returns (added, not_receipts).
    One already held but now seen on our relay is marked on-relay."""
    ensure(conn)
    added = skipped = 0
    for eid, ev in events.items():
        if not is_receipt(policy, ev):
            skipped += 1
            continue
        amount = _tag(ev, "amount")
        cur = conn.execute(
            "INSERT OR IGNORE INTO playback_receipts (id, kind, pubkey, d, created_at, action, "
            "amount_msat, app, raw_json, first_seen, relay, relay_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (eid, ev["kind"], ev["pubkey"], _tag(ev, "d") if ev["kind"] == SUMMARY_KIND else None,
             ev["created_at"], _tag(ev, "action"),
             _int(amount), _tag(ev, "app"),
             json.dumps(ev, separators=(",", ":")), now,
             "on-relay" if eid in on_home else None, now if eid in on_home else None))
        added += cur.rowcount
        if eid in on_home and not cur.rowcount:
            conn.execute("UPDATE playback_receipts SET relay='on-relay', relay_at=? "
                         "WHERE id=? AND (relay IS NULL OR relay='excluded')", (now, eid))
    conn.commit()
    return added, skipped


# ── sending ───────────────────────────────────────────────────────────────────
def pending(conn, policy, excludes, now):
    """Receipts to send, oldest first; marks (and unmarks) the excluded, and
    marks a 33369 a newer one has replaced."""
    ensure(conn)
    newest = {(pk, d): eid for pk, d, eid in conn.execute(
        "SELECT pubkey, d, id FROM playback_receipts WHERE kind=? "
        "ORDER BY created_at, id DESC", (SUMMARY_KIND,))}      # the replaceable rule: later, then lower id
    # Every older total, sent or not, so one already in D1 is deleted there
    # (d1_plan) once its replacement has arrived (the Coordinator, 2027-01-01).
    for eid, pk, d in conn.execute(
            "SELECT id, pubkey, d FROM playback_receipts WHERE kind=? AND relay IS NOT 'superseded'",
            (SUMMARY_KIND,)).fetchall():
        if newest.get((pk, d)) != eid:
            conn.execute("UPDATE playback_receipts SET relay='superseded', relay_at=? WHERE id=?", (now, eid))
    out = []
    for eid, raw, status, kind, pk, d in conn.execute(
            "SELECT id, raw_json, relay, kind, pubkey, d FROM playback_receipts "
            "WHERE relay IS NULL OR relay='excluded' ORDER BY created_at, id").fetchall():
        ev = json.loads(raw)
        hit = excludes.match(ev)
        if hit and status != "excluded":
            conn.execute("UPDATE playback_receipts SET relay='excluded', relay_at=? WHERE id=?", (now, eid))
        elif not hit:
            if status == "excluded":
                conn.execute("UPDATE playback_receipts SET relay=NULL, relay_at=NULL WHERE id=?", (eid,))
            out.append(ev)
    conn.commit()
    return out


def outcome(ok, msg):
    """'ok', 'duplicate', 'refused: …' (final), or None (retry next run)."""
    msg = msg or ""
    if ok:
        return "duplicate" if msg.startswith("duplicate:") else "ok"
    if msg.startswith("duplicate:"):
        return "duplicate"
    if msg.startswith(("blocked:", "invalid:")):
        return "refused: " + msg[:200]
    return None


def send(conn, events, now, connect=None, log=print):
    """EVENT each over one socket; record each answer. Returns {status: n}."""
    connect = connect or (lambda: websocket.create_connection(HOME_RELAY, timeout=OK_WAIT))
    counts = {}
    if not events:
        return counts
    try:
        ws = connect()
    except Exception as e:
        log(f"  [warn] playback: {HOME_RELAY} unreachable ({e}); next run retries")
        return {"retry": len(events)}
    try:
        for i, ev in enumerate(events[:SEND_MAX]):
            ws.send(json.dumps(["EVENT", ev]))
            answer = None
            deadline = time.monotonic() + OK_WAIT
            while time.monotonic() < deadline:
                try:
                    msg = json.loads(ws.recv())
                except Exception:
                    break
                if isinstance(msg, list) and len(msg) >= 3 and msg[0] == "OK" and msg[1] == ev["id"]:
                    answer = outcome(bool(msg[2]), msg[3] if len(msg) > 3 else "")
                    break
            if answer is None:
                counts["retry"] = counts.get("retry", 0) + len(events) - i
                break                           # a rate limit or a dead socket: stop, next run
            key = "refused" if answer.startswith("refused") else answer
            counts[key] = counts.get(key, 0) + 1
            conn.execute("UPDATE playback_receipts SET relay=?, relay_at=? WHERE id=?",
                         (answer, now, ev["id"]))
            conn.commit()
        else:
            if len(events) > SEND_MAX:
                counts["later"] = len(events) - SEND_MAX
    finally:
        try:
            ws.close()
        except Exception:
            pass
    return counts


# ── D1 ────────────────────────────────────────────────────────────────────────
def _int(v):
    return int(v) if isinstance(v, str) and _DIGITS.fullmatch(v) else None


def d1_row(ev):
    """The D1 columns of one receipt."""
    ids = {}
    for t in ev.get("tags") or []:
        if isinstance(t, list) and len(t) >= 2 and t[0] == "i" and isinstance(t[1], str):
            for col, prefix in (("publisher_guid", "podcast:publisher:guid:"),
                                ("item_guid", "podcast:item:guid:"), ("feed_guid", "podcast:guid:")):
                if t[1].startswith(prefix):
                    ids.setdefault(col, t[1][len(prefix):])
                    break
    return (ev["id"], ev["kind"], ev["pubkey"], _tag(ev, "d") if ev["kind"] == SUMMARY_KIND else None,
            ids.get("feed_guid"), ids.get("item_guid"), ids.get("publisher_guid"), _tag(ev, "action"),
            _int(_tag(ev, "amount")), _int(_tag(ev, "start")), _int(_tag(ev, "end")),
            _int(_tag(ev, "position")), _tag(ev, "session"), _tag(ev, "app"), ev["created_at"])


D1_COLS = ("id,kind,pubkey,d,feed_guid,item_guid,publisher_guid,action,amount_msat,start_at,end_at,"
           "position,session,app,created_at")
GONE = ("excluded", "superseded")


def d1_plan(conn, q, excludes=None):
    """(insert statements with their ids, delete statement with its ids).
    With `excludes`, a landed row the list now names is deleted too (and
    marked excluded, so it is not sent or landed again while it is listed)."""
    ensure(conn)
    if excludes is not None:
        for eid, raw in conn.execute(
                "SELECT id, raw_json FROM playback_receipts WHERE d1_at IS NOT NULL "
                f"AND relay NOT IN {GONE}").fetchall():
            if excludes.match(json.loads(raw)):
                conn.execute("UPDATE playback_receipts SET relay='excluded' WHERE id=?", (eid,))
        conn.commit()
    new = conn.execute(
        "SELECT id, raw_json FROM playback_receipts WHERE d1_at IS NULL AND relay IS NOT NULL "
        f"AND relay NOT IN {GONE} AND relay NOT LIKE 'refused%' ORDER BY created_at, id").fetchall()
    inserts = []
    for i in range(0, len(new), D1_BATCH):
        chunk = new[i:i + D1_BATCH]
        rows = ",".join("(" + ",".join(q(v) for v in d1_row(json.loads(raw))) + ")" for _, raw in chunk)
        inserts.append((f"INSERT OR REPLACE INTO playback_receipts ({D1_COLS}) VALUES {rows};",
                        [eid for eid, _ in chunk]))
    gone = [eid for (eid,) in conn.execute(
        f"SELECT id FROM playback_receipts WHERE d1_at IS NOT NULL AND relay IN {GONE}")]
    delete = (f"DELETE FROM playback_receipts WHERE id IN ({','.join(q(e) for e in gone)});", gone) if gone else None
    return inserts, delete


def d1_push(conn, cf, d1_exec, q, now, excludes=None, log=print):
    """Land what is new, drop what left. Returns (rows landed, rows deleted)."""
    inserts, delete = d1_plan(conn, q, excludes)
    if not inserts and not delete:
        return 0, 0
    ok, detail = d1_exec(*cf, "\n".join(D1_DDL))
    if not ok:
        log(f"[warn] playback: D1 table not created: {detail}")
        return 0, 0
    landed = dropped = 0
    for sql, ids in inserts:
        ok, detail = d1_exec(*cf, sql)
        if not ok:
            log(f"[warn] playback: {len(ids)} row(s) not pushed: {detail}")
            break
        conn.executemany("UPDATE playback_receipts SET d1_at=? WHERE id=?", [(now, e) for e in ids])
        conn.commit()
        landed += len(ids)
    if delete:
        ok, detail = d1_exec(*cf, delete[0])
        if ok:
            conn.executemany("UPDATE playback_receipts SET d1_at=NULL WHERE id=?", [(e,) for e in delete[1]])
            conn.commit()
            dropped = len(delete[1])
        else:
            log(f"[warn] playback: {len(delete[1])} row(s) not deleted from D1: {detail}")
    return landed, dropped


def summary(conn):
    ensure(conn)
    return dict(conn.execute(
        "SELECT COALESCE(CASE WHEN relay LIKE 'refused%' THEN 'refused' ELSE relay END, 'pending'), "
        "COUNT(*) FROM playback_receipts GROUP BY 1").fetchall())
