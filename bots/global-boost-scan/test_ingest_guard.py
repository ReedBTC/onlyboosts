#!/usr/bin/env python3
"""What a relay or a feed may put into the index (2026-12-10, the Coordinator's
review after the Primal worm). Run: python3 test_ingest_guard.py  (from this
directory).

What it holds:
  * an event is accepted only with its own id and a valid signature: a wrong
    id (pynostr's verify() never compared it), tampered content, a float or
    inf created_at, malformed tags all fail; a relay's off-filter event is
    refused by query_relay;
  * a kind 0 whose content is not a JSON object is skipped, not raised;
  * upsert_boosts drops a far-future or non-int date and a guid longer than a
    key, caps the message and strips NULs and lone surrogates;
  * profiles and feed text are capped, a too-long URL is dropped, not cut;
  * d1_sync.q() never writes inf, NaN or True, and _fit skips a statement D1
    would refuse for size.
"""
import json
import os
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
from pynostr.event import Event        # noqa: E402
from pynostr.key import PrivateKey     # noqa: E402

import collector_common               # noqa: E402
import d1_sync                        # noqa: E402
import db                             # noqa: E402
import enrich                         # noqa: E402
from nostr_utils import accept_event, verify_raw_event   # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


KEY = PrivateKey()


def signed(content="hello", kind=1, tags=None, key=KEY):
    ev = Event(content=content, kind=kind, tags=tags or [], created_at=1_796_000_000)
    ev.sign(key.hex())
    return ev.to_dict()


print("verify_raw_event")
good = signed(tags=[["t", "boost"], ["amount", "1000"]])
check(verify_raw_event(good), "a signed event verifies")
check(verify_raw_event(signed(content="café ⚡ \"q\" \\ \n\t\x01")),
      "escapes and non-ASCII serialize as NIP-01 does")
check(not verify_raw_event({**good, "id": "0" * 64}), "a replayed event under an invented id fails")
check(not verify_raw_event({**good, "content": "hellp"}), "tampered content fails")
check(not verify_raw_event({**good, "pubkey": signed(key=PrivateKey())["pubkey"]}),
      "another pubkey fails")
check(not verify_raw_event({**good, "created_at": float("inf")}), "inf created_at fails")
check(not verify_raw_event({**good, "created_at": 1_796_000_000.0}), "float created_at fails")
check(not verify_raw_event({**good, "kind": True}), "bool kind fails")
check(not verify_raw_event({**good, "tags": [["t", 1]]}), "a non-string tag value fails")
check(not verify_raw_event({**good, "sig": good["sig"][:-2]}), "a short sig fails")
check(not verify_raw_event("nope"), "a non-dict fails")
check(accept_event(good, [{"kinds": [0]}, {"kinds": [1]}]), "accepted when one filter matches")
check(not accept_event(good, [{"kinds": [0]}]), "refused off-kind")
check(not accept_event(good, [{"authors": ["ab" * 32]}]), "refused off-author")


print("query_relay")


class FakeWS:
    def __init__(self, msgs):
        self.msgs = [json.dumps(m) for m in msgs]

    def send(self, _):
        pass

    def settimeout(self, _):
        pass

    def recv(self):
        return self.msgs.pop(0)

    def close(self):
        pass


forged = {**good, "content": "forged"}
other_kind = signed(kind=7)
msgs = [["EVENT", "cf", good], ["EVENT", "cf", forged], ["EVENT", "cf", other_kind],
        ["EVENT", "cf", "junk"], ["EOSE", "cf"]]
real = collector_common.websocket.create_connection
real_sock = collector_common.safe_fetch.relay_socket
collector_common.websocket.create_connection = lambda *a, **k: FakeWS(list(msgs))
collector_common.safe_fetch.relay_socket = lambda *a, **k: None
try:
    got = collector_common.query_relay("wss://fake", {"kinds": [1]})
finally:
    collector_common.websocket.create_connection = real
    collector_common.safe_fetch.relay_socket = real_sock
check([e["id"] for e in got] == [good["id"]], "only the verified, asked-for event comes back")


print("resolve_profiles")
k2 = PrivateKey()
p_list = signed(content="[1, 2]", kind=0, key=KEY)
p_ok = signed(content=json.dumps({"name": "Rollz", "about": {"x": 1}, "picture": "https://p/x.png"}),
              kind=0, key=k2)
enrich.query_relay = lambda relay, filt, **kw: [p_list, p_ok]
try:
    profs = enrich.resolve_profiles([KEY.public_key.hex(), k2.public_key.hex()], ["wss://fake"],
                                    log=lambda *a: None)
    check(KEY.public_key.hex() not in profs, "a list-content kind 0 is skipped, not raised")
    p = profs.get(k2.public_key.hex()) or {}
    check(p.get("name") == "Rollz" and p.get("about") is None, "a non-string field is None")
except Exception as e:
    check(False, f"resolve_profiles raised {type(e).__name__}: {e}")


print("upsert_boosts")
d = tempfile.mkdtemp()
conn = db.connect(os.path.join(d, "t.db"), apply_exclusions=False)
now = int(time.time())


def boost(eid, **kw):
    return {"event_id": eid, "booster_pubkey": "ab" * 32, "created_at": now - 60, "sats": 100,
            "podcast_guid": "show", "item_guid": "ep", "message": "hi", "client_id": "test",
            "raw": {"id": eid}, **kw}


new = db.upsert_boosts(conn, [
    boost("ok"),
    boost("future", created_at=now + 86_400 * 365 * 75),
    boost("floaty", created_at=float(now)),
    boost("longguid", item_guid="g" * 5000),
    boost("big", message="x" * 500_000 + "\x00", sats=float("inf")),
    boost("nul", message="a\x00b", item_url="https://" + "u" * 5000),
    boost("surrogate", message="\ud800 hi"),
])
ids = {r[0] for r in conn.execute("SELECT event_id FROM boosts")}
check(ids == {"ok", "big", "nul", "surrogate"}, f"far-future, float-dated and long-guid rows dropped ({sorted(ids)})")
row = conn.execute("SELECT message, sats FROM boosts WHERE event_id='big'").fetchone()
check(len(row[0].encode()) == db.BOOST_MESSAGE_MAX and row[1] is None, "message capped, inf sats None")
row = conn.execute("SELECT message, item_url FROM boosts WHERE event_id='nul'").fetchone()
check(row[0] == "ab" and row[1] is None, "NUL stripped, over-long URL dropped not cut")
check(conn.execute("SELECT message FROM boosts WHERE event_id='surrogate'").fetchone()[0] == "? hi",
      "a lone surrogate is replaced, not a bind error")


print("profiles and feed text")
db.upsert_profile(conn, "ab" * 32, {"name": "n\x00" * 10_000, "picture": "data:image/png;base64," + "A" * 12_000,
                                    "banner": "https://" + "b" * 20_000, "about": None, "event_at": 5})
r = conn.execute("SELECT name, picture, banner, event_at FROM profiles").fetchone()
check(len(r[0].encode()) == db.PROFILE_FIELD_MAX and "\x00" not in r[0], "profile name capped, NUL-free")
check(r[1].startswith("data:image") and len(r[1]) > 12_000, "a 12 KB data: picture survives")
check(r[2] is None and r[3] == 5, "an over-long banner URL is dropped; event_at kept")
ep = db._clean_fields({"item_guid": "ep", "description": "d" * 100_000, "title": "t" * 10_000,
                       "enclosure_url": "https://" + "e" * 10_000, "duration": 5},
                      {"description": db.FEED_DESCRIPTION_MAX})
check(len(ep["description"]) == db.FEED_DESCRIPTION_MAX and len(ep["title"]) == db.FEED_TEXT_MAX
      and ep["enclosure_url"] is None and ep["duration"] == 5, "feed text capped, long URL dropped")


print("d1_sync")
check(d1_sync.q(True) == "1" and d1_sync.q(float("inf")) == "NULL" and d1_sync.q(float("nan")) == "NULL",
      "q(): bool and non-finite")
check(d1_sync.q("a\x00'b") == "'a''b'", "q(): NUL stripped, quote doubled")
check(d1_sync._fit(["SELECT 1;", "INSERT " + "x" * 200_000]) == ["SELECT 1;"], "_fit skips an oversized statement")

if failures:
    print(f"\n{len(failures)} FAILED"); sys.exit(1)
print("\nall passed")
