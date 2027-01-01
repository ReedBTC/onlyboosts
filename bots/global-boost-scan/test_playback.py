#!/usr/bin/env python3
"""Tests for playback.py (kind 3369): paging, the shape, storing, excludes, the send.

    python3 bots/global-boost-scan/test_playback.py
"""
import json
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))
import playback  # noqa: E402

failures = 0


def check(cond, label):
    global failures
    print(("ok   " if cond else "FAIL ") + label)
    if not cond:
        failures += 1


policy = playback.load_policy()
PK = "a" * 64


def rc(n, ts, action="auto", pubkey=PK, show="show-1", extra=()):
    tags = [["i", f"podcast:guid:{show}"], ["k", "podcast:guid"], ["amount", "21000"],
            ["action", action], ["start", str(ts)], ["end", str(ts + 180)], ["app", "OnlyBoosts Radio"]]
    return {"id": f"{n:064x}", "pubkey": pubkey, "kind": 3369, "created_at": ts,
            "tags": tags + [list(t) for t in extra], "content": "", "sig": ""}


# ── paging ────────────────────────────────────────────────────────────────────
store_ = [rc(i, 1_800_000_000 + i // 3) for i in range(1234)]   # three to a second


def fake_query(relay, filt, **kw):
    evs = [e for e in store_ if ("since" not in filt or e["created_at"] >= filt["since"])
           and ("until" not in filt or e["created_at"] <= filt["until"])]
    return sorted(evs, key=lambda e: -e["created_at"])[:filt["limit"]]


got = playback.read_relay("wss://x", None, fake_query)
check(len(got) == 1234, "paging by until reads all 1,234, seconds shared across pages included")
check(len(playback.read_relay("wss://x", 1_800_000_400, fake_query)) == 1234 - 1200,
      "a since watermark reads only what is newer")

# ── the shape and storing ─────────────────────────────────────────────────────
conn = sqlite3.connect(":memory:")
events = {e["id"]: e for e in [
    rc(1, 100), rc(2, 200, action="stream"), rc(3, 300, show="show-x"),
    rc(4, 400, extra=[("p", "b" * 64)]), rc(5, 500, action="zap"), rc(6, 600)]}
added, skipped = playback.store(conn, events, {f"{6:064x}"}, policy, 1000)
check((added, skipped) == (4, 2), "a p tag or an unknown action is not kept; four are")
check(playback.newest_held(conn) == 600, "the watermark is the newest held")
check(playback.store(conn, events, set(), policy, 1001) == (0, 2), "a second read adds nothing")
row = conn.execute(f"SELECT relay FROM playback_receipts WHERE id='{6:064x}'").fetchone()
check(row[0] == "on-relay", "a receipt read from our relay is never sent")
playback.store(conn, events, {f"{1:064x}"}, policy, 1002)
check(conn.execute(f"SELECT relay FROM playback_receipts WHERE id='{1:064x}'").fetchone()[0] == "on-relay",
      "one later seen on our relay is marked so")
check(json.loads(conn.execute(f"SELECT raw_json FROM playback_receipts WHERE id='{2:064x}'").fetchone()[0])
      == events[f"{2:064x}"], "kept as originally signed")

# ── excludes ──────────────────────────────────────────────────────────────────
ex = policy.Excludes({"shows": [{"guid": "show-x", "reason": "r"}]})
todo = playback.pending(conn, policy, ex, 1003)
check([e["id"][-1] for e in todo] == ["2"], "an excluded show's receipt is held back")
status = lambda n: conn.execute(f"SELECT relay FROM playback_receipts WHERE id='{n:064x}'").fetchone()[0]  # noqa: E731
check(status(3) == "excluded", "and marked excluded")
todo = playback.pending(conn, policy, policy.Excludes({}), 1004)
check(sorted(e["id"][-1] for e in todo) == ["2", "3"], "off the list, it goes out")

# ── 33369, the running total ──────────────────────────────────────────────────
def sm(n, ts, d="podcast:guid:show-1", pubkey=PK):
    return {"id": f"{n:064x}", "pubkey": pubkey, "kind": 33369, "created_at": ts, "content": "", "sig": "",
            "tags": [["d", d], ["i", d], ["amount", str(1000 * n)]]}


c3 = sqlite3.connect(":memory:")
sums = [sm(31, 100), sm(32, 200), sm(33, 200), sm(34, 150, d="podcast:guid:show-2"),
        sm(35, 300, pubkey="b" * 64)]
check(playback.store(c3, {e["id"]: e for e in sums}, set(), policy, 1) == (5, 0), "summaries are kept")
todo = playback.pending(c3, policy, policy.Excludes({}), 2)
check(sorted(e["id"][-2:] for e in todo) == ["20", "22", "23"],
      "only each author's newest per d is sent; a tie goes to the lower id")
check(playback.summary(c3).get("superseded") == 2, "the replaced two are marked superseded")
check(conn.execute("SELECT kind, d FROM playback_receipts WHERE id=?", (f"{2:064x}",)).fetchone() == (3369, None),
      "a receipt has no d")

# ── the send ──────────────────────────────────────────────────────────────────
check(playback.outcome(True, "") == "ok", "OK true")
check(playback.outcome(False, "duplicate: have it") == "duplicate", "a duplicate is done")
check(playback.outcome(False, "blocked: no").startswith("refused"), "blocked is final")
check(playback.outcome(False, "rate-limited: later") is None, "a rate limit is retried")


class Sock:
    def __init__(self, answers):
        self.answers, self.q = answers, []

    def send(self, m):
        m = json.loads(m)
        a = self.answers.pop(0)
        if a is not None:
            self.q.append(json.dumps(["OK", m[1]["id"], a[0], a[1]]))

    def recv(self):
        if not self.q:
            raise TimeoutError
        return self.q.pop(0)

    def close(self):
        pass


playback.OK_WAIT = 0.2
evs = [rc(10 + i, 1000 + i) for i in range(4)]
c2 = sqlite3.connect(":memory:")
playback.store(c2, {e["id"]: e for e in evs}, set(), policy, 1)
todo = playback.pending(c2, policy, policy.Excludes({}), 2)
got = playback.send(c2, todo, 3, connect=lambda: Sock([(True, ""), (False, "blocked: x"),
                                                        (False, "rate-limited: slow"), (True, "")]))
check(got == {"ok": 1, "refused": 1, "retry": 2}, "a rate limit stops the run with the rest pending")
check(len(playback.pending(c2, policy, policy.Excludes({}), 4)) == 2, "next run: the two left")
playback.SEND_MAX = 1
got = playback.send(c2, playback.pending(c2, policy, policy.Excludes({}), 5), 6,
                    connect=lambda: Sock([(True, "")]))
check(got == {"ok": 1, "later": 1}, "at most SEND_MAX a run")
check(playback.summary(c2) == {"ok": 2, "refused": 1, "pending": 1}, "the summary counts each state")
got = playback.send(c2, playback.pending(c2, policy, policy.Excludes({}), 7), 8,
                    connect=lambda: (_ for _ in ()).throw(OSError("down")), log=lambda m: None)
check(got == {"retry": 1}, "an unreachable relay sends nothing and retries")

# ── D1 ────────────────────────────────────────────────────────────────────────
import sqlite3 as _sq  # noqa: E402
q = lambda v: "NULL" if v is None else (str(v) if isinstance(v, int) else "'" + str(v).replace("'", "''") + "'")  # noqa: E731
d1 = _sq.connect(":memory:")
calls = []


def d1_exec(url, hdr, sql):
    calls.append(sql)
    d1.executescript(sql)
    return True, None


c4 = _sq.connect(":memory:")
recs = [rc(50, 100), rc(51, 110, show="show-x"), rc(52, 120, extra=[("i", "podcast:item:guid:it-1"),
                                                                     ("position", "412"), ("session", "s1")])]
sums4 = [sm(60, 100), sm(61, 200)]
playback.store(c4, {e["id"]: e for e in recs + sums4}, {recs[0]["id"]}, policy, 1)
ex4 = policy.Excludes({"shows": [{"guid": "show-x", "reason": "r"}]})
todo = playback.pending(c4, policy, ex4, 2)
check(playback.d1_push(c4, ("u", {}), d1_exec, q, 3) == (1, 0), "only what is on the relay lands in D1")
playback.SEND_MAX = 100
playback.send(c4, todo, 4, connect=lambda: Sock([(True, ""), (True, "")]))
check(playback.d1_push(c4, ("u", {}), d1_exec, q, 5) == (2, 0), "once sent, the rest land")
got = d1.execute("SELECT id, kind, d, feed_guid, item_guid, action, amount_msat, start_at, position, session, app "
                 "FROM playback_receipts ORDER BY id").fetchall()
check([r[0][-2:] for r in got] == ["32", "34", "3d"], "no excluded show, no superseded total")
check(got[1][1:] == (3369, None, "show-1", "it-1", "auto", 21000, 120, 412, "s1", "OnlyBoosts Radio"),
      "a receipt's columns are read from its tags")
check(got[2][1:5] == (33369, "podcast:guid:show-1", "show-1", None), "a total's d and feed")
check(playback.d1_push(c4, ("u", {}), d1_exec, q, 6) == (0, 0), "nothing new: no D1 call")
n = len(calls)
playback.d1_push(c4, ("u", {}), d1_exec, q, 7, excludes=policy.Excludes({"boosters": [{"pubkey": PK, "reason": "r"}]}))
check(d1.execute("SELECT COUNT(*) FROM playback_receipts").fetchone()[0] == 0 and len(calls) > n,
      "a booster listed later: their rows leave D1 on the next read")
check(playback.DRY_RUN is False, "the send is on (Reed, 2027-01-01)")

# the Coordinator's two findings (2027-01-01)
newer = sm(62, 300)
playback.store(c4, {newer["id"]: newer}, set(), policy, 8)
c4.execute("UPDATE playback_receipts SET relay=NULL, d1_at=NULL WHERE relay='excluded'")   # the booster is off the list
todo = playback.pending(c4, policy, policy.Excludes({}), 9)
playback.send(c4, todo, 10, connect=lambda: Sock([(True, "")] * len(todo)))
playback.d1_push(c4, ("u", {}), d1_exec, q, 11)
check(d1.execute("SELECT id FROM playback_receipts WHERE kind=33369").fetchall() == [(newer["id"],)],
      "a total already in D1 is deleted there once its replacement lands")
odd = rc(70, 500)
odd["tags"] = [t for t in odd["tags"] if t[0] != "amount"] + [["amount", "\u00b2"]]
check(playback.store(c4, {odd["id"]: odd}, set(), policy, 12) == (0, 1), "an amount of \"\u00b2\" is skipped, not raised")

print(f"\n{'FAILED: ' + str(failures) if failures else 'all passed'}")
sys.exit(1 if failures else 0)
