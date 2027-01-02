#!/usr/bin/env python3
"""Tests for relay/policy/policy.py, the relay.onlyboosts.social write policy.

    python3 relay/test_policy.py [path/to/onlyboosts.db]

With the collector's database (default bots/global-boost-scan/data/onlyboosts.db,
skipped if absent) it also replays every indexed boost as its author would
publish it, and checks the plugin's exclusion match never refuses a boost the
site publishes (the collector's own import bypasses the plugin).
"""
import json
import os
import sqlite3
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "policy"))
import policy  # noqa: E402

REPO = os.path.dirname(HERE)
failures = 0


def check(cond, label):
    global failures
    print(("ok   " if cond else "FAIL ") + label)
    if not cond:
        failures += 1


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t


PK = "a" * 64
OB_NPUB = "npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck"
OB_HEX = "9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c"
EXCLUDES = {
    "_readme": ["x"],
    "shows": [{"guid": "show-x", "reason": "r"}, {"feed": "https://x.test/feed.xml", "reason": "r"}],
    "episodes": [{"guid": "ep-x", "reason": "r"}],
    "boosters": [{"npub": OB_NPUB, "reason": "r"}, {"pubkey": "C" * 64, "reason": "r"}],
    "boosts": [{"id": "D" * 64, "reason": "r"}],
}


def ev(kind=1, tags=(), pubkey=PK, id_="e" * 64):
    return {"id": id_, "pubkey": pubkey, "kind": kind, "tags": [list(t) for t in tags],
            "content": "", "created_at": 0, "sig": ""}


def req(event, ip="1.2.3.4"):
    return {"type": "new", "event": event, "receivedAt": 0, "sourceType": "IP4", "sourceInfo": ip}


def fresh(excludes=EXCLUDES):
    return policy.State(policy.Excludes(excludes) if excludes is not None else None, now=Clock())


def action(event, state=None, **kw):
    return policy.decide(req(event, **kw), state or fresh())[0]


BOOST = [("i", "podcast:item:guid:ep-1"), ("i", "podcast:guid:show-1"), ("t", "boost")]

# ── bech32 ────────────────────────────────────────────────────────────────────
check(policy.npub_to_hex(OB_NPUB) == OB_HEX, "npub decodes to the site's hex pubkey")
check(policy.npub_to_hex(OB_NPUB[:-1] + "q") is None, "an npub with a bad checksum decodes to nothing")
check(policy.npub_to_hex("nsec1abc") is None, "a non-npub decodes to nothing")

# ── kind 1 ────────────────────────────────────────────────────────────────────
check(action(ev(tags=BOOST)) == "accept", "a tagged boost is accepted")
check(action(ev(tags=[("i", "podcast:guid:show-1"), ("t", "value4value")])) == "accept",
      "a show-level boost with t=value4value is accepted")
check(action(ev(tags=[("i", "podcast:item:guid:ep-1"), ("amount", "21000")])) == "accept",
      "a boost with only an amount tag is accepted")
check(action(ev(tags=[("i", "podcast:item:guid:ep-1")])) == "reject",
      "a podcast note with no boost signal is refused")
check(action(ev(tags=[("i", "podcast:item:guid:ep-1"), ("amount", "0")])) == "reject",
      "amount 0 is no boost signal")
check(action(ev(tags=[("i", "podcast:item:guid:ep-1"), ("amount", "-5")])) == "reject",
      "a negative amount is no boost signal")
check(action(ev(tags=[("i", "isbn:123"), ("t", "boost")])) == "reject",
      "a NIP-73 tag that is not a podcast is refused")
check(action(ev(tags=[("t", "boost")])) == "reject", "t=boost alone is refused")
fountain = ev(tags=[("i", "podcast:item:guid:ep-1"), ("k", "podcast:item:guid")])
fountain["content"] = "Great show!\n\nnostr:nevent1qqsw3znvyjjtrhcmya3vm3e7xjq8wkptnvpwwlnxwrwqgfxuhkdzlrgprdmhxue69uhhyetvv9ujuam9wd6x2unwvf6xxtnrdakj7q3qa"
check(action(fountain) == "accept", "a Fountain boost quoting its zap receipt in the text is accepted")
check(action(ev(tags=[("i", "podcast:item:guid:ep-1"), ("q", "f" * 64)])) == "accept",
      "a podcast note with a q tag is accepted")
check(action(ev(tags=[("i", "podcast:item:guid:ep-1"), ("e", "short")])) == "reject",
      "an e tag that is not an event id is no boost signal")
nopod = ev(); nopod["content"] = fountain["content"]
check(action(nopod) == "reject", "a quote with no podcast tag is refused")
check(action(ev()) == "reject", "a plain kind 1 is refused")
check(action(ev(tags=[("t", "onlyboosts-alpha"), ("client", "onlyboosts")])) == "accept",
      "an OnlyBoosts bug report is accepted")
check(action(ev(tags=[("t", "localbitcoiners-alpha"), ("client", "localbitcoiners")])) == "accept",
      "a Local Bitcoiners bug report is accepted")
check(action(ev(tags=[("t", "mynostr-alpha"), ("client", "onlyboosts")])) == "reject",
      "a bug tag that belongs to another client is refused")
check(action(ev(tags=[("client", "onlyboosts")])) == "reject", "a client tag alone is refused")

# ── excludes.json ─────────────────────────────────────────────────────────────
check(action(ev(tags=[("i", "podcast:guid:show-x"), ("t", "boost")])) == "reject", "a listed show")
check(action(ev(tags=[("i", "podcast:item:guid:show-x"), ("t", "boost")])) == "reject",
      "a listed show guid signed in the item slot")
check(action(ev(tags=[("i", "podcast:guid:ep-x"), ("t", "boost")])) == "reject",
      "a listed episode guid signed in the show slot")
check(action(ev(tags=[("i", "podcast:guid:other", "https://x.test/feed.xml"), ("t", "boost")])) == "reject",
      "a listed feed URL on the show tag's URL hint")
check(action(ev(tags=BOOST, pubkey=OB_HEX)) == "reject", "a booster listed by npub")
check(action(ev(tags=BOOST, pubkey="c" * 64)) == "reject", "a booster listed by uppercase hex")
check(action(ev(tags=BOOST, id_="d" * 64)) == "reject", "a listed note id")
check(action(ev(tags=BOOST + [("amount", str(5_000_001 * 1000))])) == "reject",
      "a public boost over the 5,000,000-sat cap")
check(action(ev(tags=BOOST + [("amount", str(5_000_000_000))])) == "accept",
      "a public boost at exactly the cap")
check(action(ev(kind=0, pubkey=OB_HEX)) == "reject", "a listed booster's profile")
check(action(ev(kind=3, pubkey=OB_HEX)) == "accept", "a listed booster's follow list is not a profile")
check(action(ev(tags=BOOST), state=fresh(None)) == "reject",
      "no exclusion list loaded: boosts are refused")
check(action(ev(kind=0), state=fresh(None)) == "accept",
      "no exclusion list loaded: other kinds carry on")
with open(os.path.join(REPO, "excludes.json")) as f:
    real = policy.Excludes(json.load(f))
real_show = json.load(open(os.path.join(REPO, "excludes.json")))["shows"][0]["guid"]
check(real.match(ev(tags=[("i", "podcast:guid:" + real_show)])) == "guid",
      "the repo's excludes.json loads and matches its first show")

# ── other kinds ───────────────────────────────────────────────────────────────
for k in (0, 3, 10002, 5, 10333):
    check(action(ev(kind=k)) == "accept", f"kind {k} is accepted")
for d in ("onlyboosts:settings", "onlyboosts:dont-recommend", "boostmebitch:wallet:nwc"):
    check(action(ev(kind=30078, tags=[("d", d)])) == "accept", f"app data {d}")
for d in ("nym-presence", "", "xonlyboosts:settings"):
    check(action(ev(kind=30078, tags=[("d", d)])) == "reject", f"app data {d!r} is refused")
check(action(ev(kind=30078)) == "reject", "app data with no d tag is refused")
check(action(ev(kind=30402, tags=[("client", "westernmassbitcoin"), ("d", "x")])) == "accept",
      "a Western Mass Bitcoin listing")
check(action(ev(kind=30402, tags=[("d", "x")])) == "reject", "another site's listing is refused")
check(action(ev(kind=9735, pubkey=policy.BOT_PUBKEY)) == "accept", "a zap receipt the OnlyBoosts bot signed")
check(action(ev(kind=9735)) == "reject", "anyone else's zap receipt is refused")
check(action(ev(kind=9735, pubkey="6" * 64)) == "reject", "no hub key yet: the hub's zap receipt is refused")
_hub, policy.HUB_PUBKEY = policy.HUB_PUBKEY, "6" * 64
ZAP = [("p", "a" * 64), ("bolt11", "lnbc210n1x"), ("description", '{"kind":9734,"content":"' + "x" * 3000 + '"}'),
       ("i", "podcast:guid:show-1"), ("k", "podcast:guid")]
check(action(ev(kind=9735, pubkey="6" * 64, tags=ZAP)) == "accept", "a zap receipt Reed's address hub signed")
check(action(ev(kind=9735, tags=ZAP)) == "reject", "another key's receipt is still refused")
check(action(ev(kind=9735, pubkey="6" * 64, tags=[("i", "podcast:guid:show-x")] + ZAP[:3])) == "reject",
      "a hub receipt naming a listed show is refused")
check(action(ev(kind=9735, pubkey="6" * 64, tags=ZAP), state=fresh(None)) == "reject",
      "no exclusion list loaded: hub receipts are refused")
shub = fresh()
got = [policy.decide(req(ev(kind=9735, pubkey="6" * 64, tags=ZAP)), shub)[0] for _ in range(121)]
check(got.count("accept") == 120 and got[-1] == "reject", "hub receipts: 120 an hour, in their own bucket")
check(policy.decide(req(ev(kind=9735, pubkey=policy.BOT_PUBKEY)), shub)[0] == "accept",
      "the hub's full bucket leaves the bot's receipts alone")
policy.HUB_PUBKEY = _hub
_stats, policy.STATS_PUBKEY = policy.STATS_PUBKEY, "5" * 64
check(action(ev(kind=30385, pubkey="5" * 64, tags=[("d", "podcast:guid:x")])) == "accept",
      "a trusted assertion the stats key signed")
check(action(ev(kind=30385, tags=[("d", "podcast:guid:x")])) == "reject", "anyone else's trusted assertion is refused")
policy.STATS_PUBKEY = None
check(action(ev(kind=30385, pubkey="5" * 64)) == "reject", "no stats key yet: every assertion is refused")
policy.STATS_PUBKEY = _stats
# kind 3369, the draft's shape: OnlyBoosts Radio's auto boost, Boost Me Bitch's stream
PLAY = [("i", "podcast:guid:show-1", "https://x.test/a.xml"), ("k", "podcast:guid"),
        ("i", "podcast:item:guid:ep-1"), ("k", "podcast:item:guid"), ("amount", "21000"),
        ("action", "auto"), ("start", "1800000000"), ("end", "1800000180"),
        ("app", "OnlyBoosts Radio"), ("alt", "21 sats streamed")]
check(action(ev(kind=3369, tags=PLAY)) == "accept", "an auto boost's playback receipt is accepted")
bmb = [t for t in PLAY if t[1] not in ("podcast:guid:show-1", "podcast:guid", "auto")] + [("action", "stream")]
check(action(ev(kind=3369, tags=bmb)) == "accept", "a stream receipt naming only the item is accepted")
check(action(ev(kind=3369, tags=[t for t in PLAY if t[0] not in ("i", "k")])) == "reject",
      "a playback receipt with no podcast tag is refused")
check(action(ev(kind=3369, tags=[("i", "isbn:1")] + [t for t in PLAY if t[0] not in ("i", "k")])) == "reject",
      "a playback receipt naming no podcast is refused")
check(action(ev(kind=3369, tags=[t for t in PLAY if t[0] != "amount"])) == "reject",
      "a playback receipt with no amount is refused")
for odd in ("\u00b2", "\u0663", " 5", "5.0"):
    check(action(ev(kind=3369, tags=[t for t in PLAY if t[0] != "amount"] + [("amount", odd)])) == "reject",
          f"a playback receipt's amount {odd!r} is refused, not an error")
    check(action(ev(tags=[("i", "podcast:item:guid:ep-1"), ("amount", odd)])) == "reject",
          f"a boost's amount {odd!r} is no boost signal")
check(action(ev(kind=3369, tags=[t for t in PLAY if t[0] != "amount"] + [("amount", "0")])) == "reject",
      "a playback receipt for 0 msats is refused")
check(action(ev(kind=3369, tags=[t for t in PLAY if t[0] != "action"])) == "reject",
      "a playback receipt with no action is refused")
check(action(ev(kind=3369, tags=[t for t in PLAY if t[0] != "action"] + [("action", "zap")])) == "reject",
      "a playback receipt with an action the draft does not name is refused")
check(action(ev(kind=3369, tags=PLAY + [("p", "b" * 64)])) == "reject", "a playback receipt with a p tag is refused")
check(action(ev(kind=3369, tags=[("i", "podcast:guid:show-x")] + PLAY[4:])) == "reject",
      "a playback receipt for a listed show is refused")
check(action(ev(kind=3369, tags=PLAY, pubkey=OB_HEX)) == "reject", "a listed booster's playback receipt is refused")
check(action(ev(kind=3369, tags=PLAY), state=fresh(None)) == "reject",
      "no exclusion list loaded: playback receipts are refused")
s3369 = fresh()
got = [policy.decide(req(ev(kind=3369, tags=PLAY)), s3369)[0] for _ in range(121)]
check(got.count("accept") == 120 and got[-1] == "reject", "playback receipts: 120 an hour per key")
check(action(ev(kind=23369, tags=PLAY)) == "accept", "a live ticker (23369) in the receipt's shape is accepted")
check(action(ev(kind=23369, tags=[t for t in PLAY if t[0] != "action"])) == "reject", "a ticker with no action is refused")
check(action(ev(kind=23369, tags=PLAY + [("p", "b" * 64)])) == "reject", "a ticker with a p tag is refused")
# kind 33369, as Boost Me Bitch writes it (relay.primal.net, 2027-01-01)
SUM = [("d", "podcast:guid:show-1"), ("i", "podcast:guid:show-1"), ("k", "podcast:guid"),
       ("amount", "100000"), ("count", "1"), ("first", "1797051653"), ("last", "1797051653")]
check(action(ev(kind=33369, tags=SUM)) == "accept", "a playback summary (33369) is accepted")
art = [("d", "podcast:publisher:guid:p-1"), ("i", "podcast:publisher:guid:p-1"), ("amount", "5000")]
check(action(ev(kind=33369, tags=art)) == "accept", "an artist's summary is accepted")
check(action(ev(kind=33369, tags=SUM[1:])) == "reject", "a summary with no d tag is refused")
check(action(ev(kind=33369, tags=[("d", "isbn:1")] + SUM[1:])) == "reject", "a summary whose d is no podcast is refused")
check(action(ev(kind=33369, tags=[t for t in SUM if t[0] != "amount"])) == "reject", "a summary with no amount is refused")
check(action(ev(kind=33369, tags=SUM + [("p", "b" * 64)])) == "reject", "a summary with a p tag is refused")
check(action(ev(kind=33369, tags=[("d", "podcast:guid:show-x"), ("i", "podcast:guid:show-x"), ("amount", "1")])) == "reject",
      "a listed show's summary is refused")
s_t = fresh()
got = [policy.decide(req(ev(kind=23369, tags=PLAY), ip=str(i)), s_t)[0] for i in range(721)]
check(got.count("accept") == 720, "tickers: 720 an hour per key")
for k in (7, 1059, 9734, 24242, 1111, 30023):
    check(action(ev(kind=k)) == "reject", f"kind {k} is refused")

# ── rate limits ───────────────────────────────────────────────────────────────
s = fresh()
got = [policy.decide(req(ev(tags=[("t", "onlyboosts-alpha"), ("client", "onlyboosts")])), s)[0]
       for _ in range(11)]
check(got.count("accept") == 10 and got[-1] == "reject", "bug reports: 10 an hour per key")
s.now.t += 3601
check(policy.decide(req(ev(tags=[("t", "onlyboosts-alpha"), ("client", "onlyboosts")])), s)[0] == "accept",
      "bug reports: the window rolls over")
s = fresh()
got = [policy.decide(req(ev(kind=0, pubkey=f"{i:064x}")), s)[0] for i in range(601)]
check(got.count("accept") == 600, "one address: 600 an hour across keys")
check(policy.decide(req(ev(kind=0, pubkey="f" * 64), ip="5.6.7.8"), s)[0] == "accept",
      "another address is unaffected")
s = fresh()
for i in range(20000):
    policy.decide(req(ev(kind=0, pubkey=f"{i:064x}"), ip=str(i)), s)
s.now.t += 7300
s.prune(s.now.t)
check(len(s.windows) == 0, "expired rate windows are pruned")

# ── the process, as strfry runs it ────────────────────────────────────────────
lines = [json.dumps(req(ev(tags=BOOST, id_="1" * 64))), "not json",
         json.dumps(req(ev(id_="2" * 64))), json.dumps({"type": "lookback"})]
p = subprocess.run([sys.executable, os.path.join(HERE, "policy", "policy.py")],
                   input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=20)
outs = [json.loads(l) for l in p.stdout.splitlines()]
check([o["action"] for o in outs] == ["reject", "reject", "reject"] and p.returncode == 0,
      "the script answers each event, survives bad input, and skips non-events")
check(outs[0].get("msg", "").startswith("error: relay policy not ready"),
      "the script refuses boosts while it has no excludes.json beside it")

# ── ingest.py import-stats (strfry import never runs this plugin) ─────────────
sys.path.insert(0, HERE)
import ingest  # noqa: E402

SK = ingest.STATS_PUBKEY
check(SK == policy.STATS_PUBKEY, "ingest.py and policy.py name the same stats key")
coord = f"30385:{SK}:podcast:guid:x"
check(ingest.stats_event_ok({"kind": 30385, "pubkey": SK, "tags": [["d", "podcast:guid:x"]]}),
      "import-stats takes the stats key's assertion")
check(ingest.stats_event_ok({"kind": 5, "pubkey": SK, "tags": [["a", coord], ["k", "30385"]]}),
      "and its withdrawal by coordinate")
check(not ingest.stats_event_ok({"kind": 30385, "pubkey": "a" * 64, "tags": []}),
      "import-stats refuses anyone else's assertion")
check(not ingest.stats_event_ok({"kind": 1, "pubkey": SK, "tags": []}), "and any other kind from the key")
check(not ingest.stats_event_ok({"kind": 5, "pubkey": SK, "tags": [["e", "b" * 64]]}),
      "a stats-key deletion by event id is refused")
check(not ingest.stats_event_ok({"kind": 5, "pubkey": SK, "tags": [["a", f"30385:{'a' * 64}:x"]]}),
      "and one naming another author's coordinate")
check(not ingest.stats_event_ok({"kind": 5, "pubkey": SK, "tags": [["a", f"1:{SK}:x"]]}),
      "and one naming another kind")
check(not ingest.stats_event_ok({"kind": 5, "pubkey": SK, "tags": [["k", "30385"]]}),
      "and one naming nothing")
m = ingest.IMPORTED.search(b"INFO| Done. Processed 3 lines. 2 added, 0 rejected, 1 dups")
check(m and m.groups() == (b"3", b"2", b"0", b"1"), "strfry's import summary is read")
_two = (b"[Writer          ]INFO| Committed 4818. Processed 5000 lines. 4818 added, 0 rejected, 0 dups\n"
        b"[Writer          ]INFO| Writer: added: 4818 dups: 0 replaced: 0 deleted: 0\n"
        b"[Writer          ]INFO| Committed 182. Processed 5000 lines. 5000 added, 0 rejected, 0 dups\n"
        b"[main thread     ]INFO| Done. Processed 5000 lines. 5000 added, 0 rejected, 0 dups\n")
m = ingest.IMPORTED.search(_two)
check(m and m.groups() == (b"5000", b"5000", b"0", b"0"),
      "the Done line is read, never a commit's line before it (the first batch, 2026-12-29)")
check(not ingest.IMPORTED.search(_two.rsplit(b"[main", 1)[0]), "an import that never printed Done is not read as done")

# ── the indexed boosts, replayed ──────────────────────────────────────────────
db = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    REPO, "bots", "global-boost-scan", "data", "onlyboosts.db")
if os.path.exists(db):
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    rows = conn.execute("SELECT raw_json, excluded FROM boosts WHERE raw_json IS NOT NULL").fetchall()
    ex = policy.Excludes(json.load(open(os.path.join(REPO, "excludes.json"))))
    public_ok = wrongly_matched = 0
    for raw, excluded in rows:
        e = json.loads(raw)
        st = policy.State(ex, now=Clock())
        st.allow = lambda key, limit: True
        if policy.decide(req(e), st)[0] == "accept":
            public_ok += 1
        # the cap is the one rule a cleared boost (screen_allow) may pass
        if not excluded and ex.match(e, cap=False):
            wrongly_matched += 1
    print(f"     {len(rows)} indexed boosts; {sum(1 for _, x in rows if not x)} published by the site")
    print(f"     {public_ok} would be accepted from their own author")
    check(wrongly_matched == 0, "the exclusion match refuses no boost the site publishes")
else:
    print(f"     (no collector database at {db}; replay skipped)")

print(f"\n{'FAILED: ' + str(failures) if failures else 'all passed'}")
sys.exit(1 if failures else 0)
