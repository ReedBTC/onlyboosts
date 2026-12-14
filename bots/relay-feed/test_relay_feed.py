#!/usr/bin/env python3
"""Tests for onlyboosts_relay_feed.py's feed step, against a scratch database
and a recorded stand-in for the VPS. Run: python3 bots/relay-feed/test_relay_feed.py"""
import json
import os
import sqlite3
import sys
import tempfile
import types

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import onlyboosts_relay_feed as feed  # noqa: E402

failures = 0


def check(cond, label):
    global failures
    print(("ok   " if cond else "FAIL ") + label)
    if not cond:
        failures += 1


tmp = tempfile.mkdtemp()
feed.DB = os.path.join(tmp, "db.sqlite")
feed.STATE = os.path.join(tmp, "state.json")
feed.EXCLUDES = os.path.join(tmp, "excludes.json")
with open(feed.EXCLUDES, "w") as f:
    f.write("{}")

conn = sqlite3.connect(feed.DB)
conn.execute("CREATE TABLE boosts (event_id TEXT PRIMARY KEY, excluded INTEGER NOT NULL DEFAULT 0, raw_json TEXT, created_at INTEGER)")
NOW = int(feed.time.time())


def add(eid, excluded=0, raw=True, age=7200):
    conn.execute("INSERT INTO boosts VALUES (?, ?, ?, ?)",
                 (eid, excluded, json.dumps({"id": eid, "kind": 1}) if raw else None, NOW - age))
    conn.commit()


calls = []
up = {"ok": True}


def fake_remote(verb, data=b"", timeout=300):
    calls.append((verb, data.decode()))
    return up["ok"], "Writer: added: 1"


feed.remote = fake_remote
live = {"accept": set(), "sent": []}


def fake_live(events):
    live["sent"].append([e["id"] for e in events])
    return {e["id"] for e in events} & live["accept"]


feed.send_live = fake_live
ARGS = types.SimpleNamespace(dry_run=False)


def run():
    calls.clear()
    live["sent"].clear()
    return feed.feed(ARGS)


def state():
    with open(feed.STATE) as f:
        return json.load(f)


def ids(verb):
    return [json.loads(l)["id"] if verb == "import" else l
            for v, d in calls if v == verb for l in d.splitlines()]


add("a"); add("b")
feed.save_state({"rowid": 1, "excluded": [], "excludes_sha": ""})
run()
check(ids("import") == ["b"], "imports only rows past the watermark")
check([v for v, _ in calls][0] == "excludes", "pushes excludes.json when its hash is new")
check(state()["rowid"] == 2, "the watermark advances on success")

run()
check(calls == [], "a run with nothing new sends nothing")

add("c", excluded=1)
run()
check(ids("import") == [] and ids("delete") == ["c"], "a row excluded on arrival is deleted, not imported")
check(state()["rowid"] == 3 and state()["excluded"] == ["c"], "and the watermark passes it")

conn.execute("UPDATE boosts SET excluded = 1 WHERE event_id = 'a'"); conn.commit()
run()
check(ids("delete") == ["a"], "a row excluded later is deleted from the relay")

conn.execute("UPDATE boosts SET excluded = 0 WHERE event_id = 'c'"); conn.commit()
run()
check(ids("import") == ["c"] and state()["excluded"] == ["a"], "a row no longer excluded is imported")

add("d", raw=False)
run()
check(calls == [] and state()["rowid"] == 4, "a row with no signed event is passed over")

up["ok"] = False
add("e")
check(run() == 0 and state()["rowid"] == 4, "a failed push keeps the watermark and is not yet an alarm")
s = state(); s["last_ok"] -= feed.STALE_AFTER + 60; feed.save_state(s)
check(run() == 1, "half an hour without a push fails the unit")
up["ok"] = True
run()
check(ids("import") == ["e"] and state()["rowid"] == 5, "the retry sends what failed")

conn.execute("UPDATE boosts SET excluded = 1 WHERE event_id = 'b'"); conn.commit()
up["ok"] = False
run()
check("b" not in state()["excluded"], "a failed delete is retried next run")
up["ok"] = True
run()
check(ids("delete") == ["b"], "and goes through")

# live delivery: a fresh boost the relay accepts over the socket is not imported
add("f", age=60); add("g", age=60); add("h")
live["accept"] = {"f"}
run()
check(live["sent"] == [["f", "g"]], "only boosts inside LIVE_WINDOW are sent live")
check(ids("import") == ["g", "h"], "what the relay refused live, and what is old, is imported")
check(state()["rowid"] == 8, "and the watermark passes all three")

add("i", age=60)
live["accept"] = {"i"}
run()
check([v for v, _ in calls if v == "import"] == [], "a run whose every boost went live makes no import call")
check(state()["rowid"] == 9, "and still advances")

add("j", age=60)
live["accept"] = set()
up["ok"] = False
run()
check(state()["rowid"] == 9, "a live refusal plus a failed import keeps the watermark")
up["ok"] = True
run()
check(ids("import") == ["j"] and state()["rowid"] == 10, "and the retry imports it")

print(f"\n{'FAILED: ' + str(failures) if failures else 'all passed'}")
sys.exit(1 if failures else 0)
