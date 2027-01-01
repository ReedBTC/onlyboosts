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
check(playback.DRY_RUN is True, "the send ships held (DRY_RUN)")

print(f"\n{'FAILED: ' + str(failures) if failures else 'all passed'}")
sys.exit(1 if failures else 0)
