#!/usr/bin/env python3
"""OnlyBoosts' Nostr figures as NIP-85 Trusted Assertions (kind 30385), one
addressable event per show, song or episode, and artist (OB-web and Reed,
2026-12-25: a design and a dry run; NOTHING IS SIGNED OR PUBLISHED until Reed
says so directly).

**The subject** is a NIP-73 identifier, the `d` tag, with the same value in an
`i` tag (a `#i` query finds it beside every other event about that podcast) and
its `k` tag. The guid is written exactly as the collector holds it, never
case-folded: a consumer queries `#d` / `#i` by exact string.

  show     podcast:guid:<feed guid>                 k podcast:guid
  item     podcast:item:guid:<item guid>            k podcast:item:guid
           plus the feed as a second `i` / `k`, since an item guid names
           no feed (161 item guids sit under more than one; those are skipped)
  artist   podcast:publisher:guid:<publisher guid>  k podcast:publisher:guid

**The figures** are the site's all-time figures, in the site's order: sats,
boosts, boosters (`boost_amount`, `boost_cnt`, `booster_cnt`), plus
`first_boost_at` / `last_boost_at`. They are counted over `db.credited_rows()`,
the rows every total on the site counts, so exclusions, duplicates, merged
guids and value-time-split credits come out the way they do on the site. No
`rank`: our chart place moves for most shows every day while their figures do
not (see the design note), which would defeat republish-on-change.

**What may be a subject.** A feed we have resolved (a `shows` row; an item needs
its `episodes` row in that feed), whether or not it has a title, and never a
dead one; never a playlist (`db.not_playlist`), never the rollup's
synthetic `unknown:` slot, never a guid the collector has folded into another
(`guid_aliases`: the canonical guid carries the figures), never a show, feed or
episode on excludes.json, and at least FLOOR_BOOSTERS boosters.

**A dead feed** (Reed, 2026-12-25: not a missing name) is one whose RSS our last
read found gone (404 or 410, `shows.podroll_status`, read daily) AND that
Podcast Index has not fetched successfully in DEAD_AFTER days, or does not list.
A 5xx, a timeout or a TLS error is never dead. Its items are left out with it.
Podcast Index is asked only about feeds our read found gone, at most weekly
(PI_CACHE_PATH). A guid no index resolved to a feed is not a subject either:
nothing says it was ever a feed (310 slugs, 110 item guids in the show slot).

**Republish only on change** (NIP-85): each subject's tag set is hashed and the
hash last published is kept in STATE_PATH. A subject that stops being one (a
new exclusion, a merge, its last boost excluded) is withdrawn with one kind-5
event whose `a` tags name each coordinate, `30385:<service pubkey>:<d>`; the
`d` value itself contains colons, so a reader splits the coordinate on the
first two only.

**Where they go** (Reed, 2026-12-25): relay.onlyboosts.social alone; whoever
wants the figures reads them there. They go in by `strfry import` over the
relay-ingest key (relay/ingest.py `import-stats`, which takes kind 30385 and its
kind-5 withdrawals from SERVICE_PUBKEY and nothing else), not over the
websocket: the first batch is 15,000 events, and nobody holds a live
subscription to figures. strfry import replaces an addressable event by its
`d`, honours an `a`-tag deletion, and takes a later republish of a withdrawn
coordinate (tested on the relay's own image, 2026-12-26).

The key's kind 0 and kind 10002 (`profile`) go wider, to PROFILE_RELAYS, so a
client can learn who the key is; they wait until the NIP-05 they name answers.

    onlyboosts_assertions.py [dry-run]     the unsigned events to DRY_RUN_PATH; no state moves
    onlyboosts_assertions.py publish       sign and import what changed (--initial: the first batch)
    onlyboosts_assertions.py tick          publish, at most hourly; run-incremental.sh calls it
    onlyboosts_assertions.py profile       the key's kind 0 and 10002, once the NIP-05 is live

Everything but dry-run refuses while DRY_RUN is True. Publish state moves only
for what the relay took: a failed import leaves it, and the next run resends.

**A tick that is refused or fails opens an issue** in ALERT_REPO, the boost
monitor's private repo (the Coordinator's finding, 2026-12-26): a refused run
repeats every tick until someone looks, and the journal's [warn] line alone
reaches nobody. One issue per ALERT_EVERY while the trouble lasts
(ALERT_PATH); the next good run clears it and says so in the journal.
"""
import argparse
import hashlib
import json
import os
import pwd
import sqlite3
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "global-boost-scan"))
import db  # noqa: E402  (credited_rows, not_playlist: the site's one definition)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))

DRY_RUN = False

KIND = 30385
SITE = "https://onlyboosts.social"
DB_PATH = os.path.join(HERE, "..", "global-boost-scan", "data", "onlyboosts.db")
STATE_PATH = os.path.join(HERE, "state_assertions.json")
PI_CACHE_PATH = os.path.join(HERE, "state_pi_dead.json")
CREDENTIALS = "/home/reed/.config/nostr-bots/credentials.env"
DEAD_AFTER = 180          # days with no good Podcast Index fetch
PI_RECHECK = 7 * 86400
GONE = ("http-404", "http-410")
DRY_RUN_PATH = os.path.join(HERE, "dry-run", "events.jsonl")

#: The service key, used for this algorithm (all-time figures) and nothing else;
#: NIP-85 wants a new key for a new algorithm (a windowed figure would be one).
NSEC_FIELD = "NSEC_ONLYBOOSTS_STATS_ALLTIME"
SERVICE_PUBKEY = "99f021997d6c4befcbe64ce98b635cb7d45eba888f68b0e1466b56a34f99c943"

#: Reed, 2026-12-25: the assertions live on our relay alone. strfry import
#: never runs the write policy, so ingest.py's `import-stats` is the gate.
ASSERTION_RELAY = "wss://relay.onlyboosts.social"
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "relay-ingest", "import-stats"]
IMPORT_BATCH = 5000
#: a kind 5 names at most this many coordinates (strfry's maxNumTags is 2000)
WITHDRAW_BATCH = 500

#: The backstops (bots/shared/nostr_utils.py's MAX_PUBLISH_PER_PROCESS, scaled
#: to a bot whose steady state is ~85 events a day): an ordinary run signs at
#: most MAX_PER_RUN and withdraws at most MAX_WITHDRAW_PER_RUN, and a run that
#: would leave fewer than KEEP_FRACTION of the published subjects is refused,
#: since an empty or half-read database would otherwise withdraw everything.
#: Past any of them the run exits non-zero and publishes nothing; --initial,
#: allowed only with no publish state, lifts MAX_PER_RUN for the first batch.
MAX_PER_RUN = 2000
MAX_INITIAL = 25000
MAX_WITHDRAW_PER_RUN = 200
KEEP_FRACTION = 0.9
TICK_EVERY = 3300        # an hour, less a little so a slow tick does not skip one

ALERT_REPO = "ReedBTC/onlyboosts-alerts"
ALERT_PATH = os.path.join(HERE, "state_alert.json")
ALERT_EVERY = 86400      # while a tick keeps failing, one issue a day at most

#: The key's profile and relay list go wider than the assertions, so a client
#: can learn who the key is (OB-web's text, 2026-12-25; the NIP-05 is live only
#: once OB-web's stats-key branch is on main, so it ships first).
PROFILE_RELAYS = [ASSERTION_RELAY, "wss://nos.lol", "wss://relay.ditto.pub", "wss://purplepag.es"]
NIP05_NAME = "stats-alltime"
NIP05_URL = f"{SITE}/.well-known/nostr.json?name={NIP05_NAME}"
PROFILE = {
    "name": "OnlyBoosts All-Time Stats",
    "about": ("All-time Nostr boost figures for podcasts and music, published by OnlyBoosts as "
              "NIP-85 trusted assertions (kind 30385) on wss://relay.onlyboosts.social. Each show, "
              "episode, song and artist carries sats, boosts and boosters. The signature says the "
              "figures are ours, not that they are right; every boost note behind them is public."),
    "nip05": f"{NIP05_NAME}@onlyboosts.social",
    "website": "https://onlyboosts.social/about#signed-stats",
    # the main OnlyBoosts account's (its kind 0, 2026-12-25); no lud16: nobody zaps a stats key
    "picture": "https://pfp.nostr.build/d095a2d157cd1948c893ea533fb05322718f540fb37b701d93f661c895edec86.png",
    "banner": "https://image.nostr.build/978ac3cbc819112efe8ba05e33b05d36b0e21ac0643b51491220572f62761424.jpg",
}

FLOOR_BOOSTERS = 1

FEED, ITEM, PUBLISHER = "podcast:guid:", "podcast:item:guid:", "podcast:publisher:guid:"


# ── the subjects ──────────────────────────────────────────────────────────────
def _excluded(conn, kind):
    return {r[0] for r in conn.execute("SELECT id FROM excluded_ids WHERE kind=?", (kind,))}


def is_dead(status, pi, now):
    """Our read found the feed gone, and Podcast Index has not fetched it in
    DEAD_AFTER days (or does not list it). `pi` is {"found", "last_good"} or None
    when unasked, which is never dead."""
    if status not in GONE or pi is None:
        return False
    return not pi.get("found") or not pi.get("last_good") or now - pi["last_good"] > DEAD_AFTER * 86400


def pi_lookup(guids, cache, now, ask):
    """Fill `cache` {guid: {"found", "last_good", "at"}} for guids not asked in
    PI_RECHECK. `ask(guid)` returns PI's feed dict or None, and raises on a
    failure, which leaves that guid unasked (so not dead)."""
    for g in guids:
        if now - cache.get(g, {}).get("at", 0) < PI_RECHECK:
            continue
        try:
            f = ask(g)
        except Exception:
            continue
        cache[g] = {"found": bool(f and f.get("id")),
                    "last_good": (f or {}).get("lastGoodHttpStatusTime") or None, "at": now}
    return cache


def subjects(conn, floor=FLOOR_BOOSTERS, dead_info=None, now=None):
    """{d: {"kind": show|item|artist, "fig": (sats, boosts, boosters, first, last),
    "feed": feed guid (items), "title": str}} for everything that may be published.
    `dead_info` is the Podcast Index cache for feeds our read found gone."""
    now = now or int(time.time())
    dead_info = dead_info or {}
    src = db.credited_rows()
    np_ = db.not_playlist("x.podcast_guid")
    titled = {g: (t, m) for g, t, m, st in conn.execute(
        "SELECT podcast_guid, title, COALESCE(medium,'podcast'), podroll_status FROM shows")
        if not is_dead(st, dead_info.get(g), now)}
    episodes = {i: (g, t) for i, g, t in conn.execute(
        "SELECT item_guid, podcast_guid, title FROM episodes")}
    folded = {r[0] for r in conn.execute("SELECT raw_guid FROM guid_aliases")}
    bad_shows = {g.lower() for g in _excluded(conn, "show")}
    feeds = _excluded(conn, "show_feed")
    if feeds:
        q = ",".join("?" * len(feeds))
        bad_shows |= {g.lower() for (g,) in conn.execute(
            f"SELECT podcast_guid FROM shows WHERE feed_url IN ({q})", list(feeds))}
    bad_items = _excluded(conn, "episode")

    def show_ok(g):
        return g in titled and g not in folded and g.lower() not in bad_shows

    fig = "COALESCE(SUM(x.sats),0), COUNT(DISTINCT x.event_id), COUNT(DISTINCT x.booster_pubkey), MIN(x.created_at), MAX(x.created_at)"
    real = "x.podcast_guid IS NOT NULL AND x.podcast_guid NOT LIKE 'unknown:%'"
    out = {}
    for g, *f in conn.execute(f"SELECT x.podcast_guid, {fig} FROM {src} x WHERE {real} AND {np_} GROUP BY x.podcast_guid"):
        if show_ok(g) and f[2] >= floor:
            out[FEED + g] = {"kind": "show", "fig": tuple(f), "title": titled[g][0], "medium": titled[g][1]}

    rows = conn.execute(f"""SELECT x.podcast_guid, x.item_guid, {fig} FROM {src} x
                            WHERE {real} AND {np_} AND COALESCE(x.item_guid,'') != ''
                            GROUP BY x.podcast_guid, x.item_guid""").fetchall()
    feeds_of = {}
    for g, i, *_ in rows:
        feeds_of.setdefault(i, set()).add(g)
    for g, i, *f in rows:
        if (len(feeds_of[i]) == 1 and show_ok(g) and episodes.get(i, (None,))[0] == g
                and i not in bad_items and f[2] >= floor):
            out[ITEM + i] = {"kind": "item", "fig": tuple(f), "feed": g, "title": episodes[i][1],
                             "medium": titled[g][1]}

    for p, t, *f in conn.execute(f"""SELECT s.publisher_guid, pub.title, {fig} FROM {src} x
                                     JOIN shows s ON s.podcast_guid = x.podcast_guid
                                     JOIN publishers pub ON pub.publisher_guid = s.publisher_guid
                                     WHERE {real} AND COALESCE(s.medium,'podcast') = 'music'
                                     GROUP BY s.publisher_guid"""):
        if f[2] >= floor:
            out[PUBLISHER + p] = {"kind": "artist", "fig": tuple(f), "title": t}
    return out


# ── the events ────────────────────────────────────────────────────────────────
def page_url(d, s):
    from urllib.parse import quote
    if s["kind"] == "show":
        return f"{SITE}/show/{quote(d[len(FEED):], safe='')}"
    if s["kind"] == "item":
        return (f"{SITE}/episode/{quote(d[len(ITEM):], safe='')}"
                f"?show={quote(s['feed'], safe='')}")
    return f"{SITE}/artist/{quote(d[len(PUBLISHER):], safe='')}"


def tags_for(d, s):
    sats, boosts, boosters, first, last = s["fig"]
    k = {"show": "podcast:guid", "item": "podcast:item:guid", "artist": "podcast:publisher:guid"}[s["kind"]]
    noun = {"show": "album" if s.get("medium") == "music" else "podcast",
            "item": "song" if s.get("medium") == "music" else "episode", "artist": "artist"}[s["kind"]]
    named = f"the {noun} {s['title']}" if s.get("title") else f"an {noun}" if noun[0] in "ae" else f"a {noun}"
    tags = [["d", d], ["i", d, page_url(d, s)], ["k", k]]
    if s["kind"] == "item":
        tags += [["i", FEED + s["feed"]], ["k", "podcast:guid"]]
    tags += [["boost_amount", str(sats)], ["boost_cnt", str(boosts)], ["booster_cnt", str(boosters)],
             ["first_boost_at", str(first)], ["last_boost_at", str(last)],
             ["alt", f"OnlyBoosts Nostr boost stats for {named}"]]
    return tags


def digest(tags):
    return hashlib.sha256(json.dumps(tags, separators=(",", ":")).encode()).hexdigest()


def plan(subs, state):
    """(events to publish [(d, tags, hash)], coordinates to withdraw [d])."""
    publish = []
    for d in sorted(subs):
        t = tags_for(d, subs[d])
        h = digest(t)
        if state.get(d) != h:
            publish.append((d, t, h))
    withdraw = sorted(d for d in state if d not in subs)
    return publish, withdraw


def template(tags, now):
    return {"kind": KIND, "created_at": now, "tags": tags, "content": ""}


def deletion(ds, now, pubkey=None):
    pubkey = pubkey or SERVICE_PUBKEY
    return {"kind": 5, "created_at": now, "content": "no longer an OnlyBoosts subject",
            "tags": [["a", f"{KIND}:{pubkey}:{d}"] for d in ds] + [["k", str(KIND)]]}


def pi_ask():
    from nostr_utils import load_config
    import enrich
    cfg = load_config(CREDENTIALS)
    key, secret = cfg.get("LOCAL_BITCOINERS_INDEX_KEY"), cfg.get("LOCAL_BITCOINERS_INDEX_SECRET")

    def ask(g):
        f = enrich.pi_get("podcasts/byguid", {"guid": g}, key, secret).get("feed")
        time.sleep(0.3)                     # serial, one host (third-party probe rule)
        return (f[0] if f else None) if isinstance(f, list) else f
    return ask


def profile_events(now):
    """The key's kind 0 and its kind 10002, whose one relay is where the
    assertions live (the same relay the NIP-05 hint names)."""
    return [{"kind": 0, "created_at": now, "tags": [], "content": json.dumps(PROFILE, ensure_ascii=False)},
            {"kind": 10002, "created_at": now, "tags": [["r", ASSERTION_RELAY]], "content": ""}]


def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def save_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, separators=(",", ":"), sort_keys=True)
    os.replace(tmp, path)


def load_state(path=None):
    """{"published": {d: tag hash}, "last_run": ts}; what the relay holds."""
    st = load_json(path or STATE_PATH, {})
    return {"published": st.get("published", {}), "last_run": st.get("last_run", 0)}


# ── signing and sending ───────────────────────────────────────────────────────
def load_key():
    """(PrivateKey, nsec) for NSEC_FIELD, refused unless it is SERVICE_PUBKEY's."""
    from nostr_utils import load_config
    from pynostr.key import PrivateKey
    nsec = load_config(CREDENTIALS).get(NSEC_FIELD)
    if not nsec:
        sys.exit(f"{NSEC_FIELD} is not in {CREDENTIALS}")
    sk = PrivateKey.from_nsec(nsec)
    if sk.public_key.hex() != SERVICE_PUBKEY:
        sys.exit(f"{NSEC_FIELD} is not the key SERVICE_PUBKEY names; nothing signed")
    return sk, nsec


def sign(ev, sk):
    """NIP-01 id and Schnorr signature, checked with the strict verifier
    before anything leaves (pynostr-verify-ignores-claimed-id)."""
    from nostr_utils import verify_raw_event
    pk = sk.public_key.hex()
    ser = json.dumps([0, pk, ev["created_at"], ev["kind"], ev["tags"], ev["content"]],
                     separators=(",", ":"), ensure_ascii=False)
    eid = hashlib.sha256(ser.encode("utf-8")).hexdigest()
    out = {"id": eid, "pubkey": pk, **ev, "sig": sk.sign(bytes.fromhex(eid)).hex()}
    if not verify_raw_event(out):
        raise RuntimeError(f"an event did not verify after signing: {eid}")
    return out


def ssh_import(lines):
    """Send signed events, one JSON per line, to ingest.py import-stats.
    (ok, stderr). ok only when strfry took every line (or already had it)."""
    import subprocess
    try:
        p = subprocess.run(SSH, input=b"".join(lines), capture_output=True, timeout=600)
    except subprocess.TimeoutExpired:
        return False, "import-stats timed out"
    return p.returncode == 0, p.stderr.decode("utf-8", "replace").strip()


def check_caps(publish, withdraw, state, n_subjects, initial):
    """None when the run may go ahead, else why not."""
    had = len(state["published"])
    if initial and had:
        return f"--initial is for the first batch, and {had} subjects are already published"
    cap = MAX_INITIAL if initial else MAX_PER_RUN
    if len(publish) > cap:
        return (f"{len(publish)} events to sign, over the cap of {cap}"
                + ("" if initial or had else "; the first batch needs --initial"))
    if len(withdraw) > MAX_WITHDRAW_PER_RUN:
        return f"{len(withdraw)} withdrawals, over the cap of {MAX_WITHDRAW_PER_RUN}"
    if had and n_subjects < KEEP_FRACTION * had:
        return f"{n_subjects} subjects against {had} published: the database looks short"
    return None


def publish(publish_, withdraw, state, sk, now, send=ssh_import, log=print):
    """Sign and send, IMPORT_BATCH at a time; the state records each batch the
    relay took, so a failure part-way loses nothing and resends nothing taken.
    Returns True when everything went."""
    pub = state["published"]
    for i in range(0, len(publish_), IMPORT_BATCH):
        chunk = publish_[i:i + IMPORT_BATCH]
        lines = [(json.dumps(sign(template(t, now), sk), separators=(",", ":"), ensure_ascii=False)
                  + "\n").encode() for _, t, _ in chunk]
        ok, err = send(lines)
        if not ok:
            log(f"[error] the relay did not take {len(chunk)} assertion(s): {err[-300:]}")
            return False
        pub.update({d: h for d, _, h in chunk})
        save_json(STATE_PATH, state)
    for i in range(0, len(withdraw), WITHDRAW_BATCH):
        ds = withdraw[i:i + WITHDRAW_BATCH]
        ok, err = send([(json.dumps(sign(deletion(ds, now), sk), separators=(",", ":")) + "\n").encode()])
        if not ok:
            log(f"[error] the relay did not take a withdrawal of {len(ds)}: {err[-300:]}")
            return False
        for d in ds:
            pub.pop(d, None)
        save_json(STATE_PATH, state)
    return True


def open_issue(title, body):
    """One issue in ALERT_REPO; returns its URL. gh needs HOME for its
    file-based token, which a systemd unit does not set for User= alone
    (global-boost-scan/monitor.py's opener)."""
    env = {**os.environ, "HOME": os.environ.get("HOME") or pwd.getpwuid(os.getuid()).pw_dir}
    out = subprocess.run(["gh", "issue", "create", "-R", ALERT_REPO, "--title", title, "--body-file", "-"],
                         input=body, capture_output=True, text=True, env=env, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(out.stderr.strip() or f"gh exited {out.returncode}")
    return out.stdout.strip().splitlines()[-1]


def alert(problem, now, path=None, opener=None, log=print):
    """An issue for a refused or failed tick, unless one went out within
    ALERT_EVERY; never raises, since the tick must carry on."""
    path = path or ALERT_PATH
    st = load_json(path, {})
    if st.get("last") and now - st["last"] < ALERT_EVERY:
        return None
    since = st.get("since") or now
    body = "\n".join([
        f"The NIP-85 stats run on the collector tick did not complete: {problem}",
        "",
        f"Failing since {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(since))}. "
        "A refused run signed nothing; a failed run kept only what the relay took. "
        "The next tick tries again, and this issue repeats at most daily while it lasts.",
        "",
        "Look: `journalctl -u onlyboosts-incremental --since today | grep -i assertions`, "
        "and `python3 bots/trusted-assertions/onlyboosts_assertions.py` (a dry run, signs nothing) "
        "for what a run would publish and why it refuses.",
        "",
        "Opened by the OnlyBoosts collector (bots/trusted-assertions/onlyboosts_assertions.py)."])
    try:
        url = (opener or open_issue)(f"Stats assertions: {problem}"[:200], body)
    except Exception as e:
        log(f"  [warn] assertions could not open an alert issue: {e}")
        return None
    save_json(path, {"since": since, "last": now, "problem": problem, "url": url})
    log(f"assertions: alert opened {url}")
    return url


def clear_alert(path=None, log=print):
    path = path or ALERT_PATH
    st = load_json(path, {})
    if st:
        os.remove(path)
        log(f"assertions: recovered; the trouble alerted at {st.get('url')} has cleared")


def nip05_live(fetch=None):
    """True when the site's nostr.json names SERVICE_PUBKEY as stats-alltime."""
    import urllib.request
    try:
        if fetch:
            body = fetch(NIP05_URL)
        else:
            with urllib.request.urlopen(urllib.request.Request(
                    NIP05_URL, headers={"User-Agent": "onlyboosts-assertions"}), timeout=15) as r:
                body = r.read(1 << 20)
        return json.loads(body).get("names", {}).get(NIP05_NAME) == SERVICE_PUBKEY
    except Exception:
        return False


def publish_profile(now):
    if not nip05_live():
        sys.exit(f"{NIP05_URL} does not name the stats key yet; the profile waits on OB-web's stats-key merge")
    from nostr_utils import publish_to_nostr
    _, nsec = load_key()
    for ev in profile_events(now):
        eid = publish_to_nostr(ev["content"], nsec, relays=PROFILE_RELAYS, extra_tags=ev["tags"],
                               kind=ev["kind"], created_at=now)
        print(f"kind {ev['kind']}: {'published ' + eid if eid else 'NOT published'}")
        if not eid:
            return 1
    return 0


# ── the run ───────────────────────────────────────────────────────────────────
def compute(db_path, floor, now):
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    gone = [g for (g,) in conn.execute(
        f"SELECT podcast_guid FROM shows WHERE podroll_status IN ({','.join('?' * len(GONE))})", GONE)]
    cache = pi_lookup(gone, load_json(PI_CACHE_PATH, {}), now, pi_ask())
    save_json(PI_CACHE_PATH, cache)     # a cache, not publish state: written in a dry run too
    status = dict(conn.execute("SELECT podcast_guid, podroll_status FROM shows"))
    dead = sum(1 for g in gone if is_dead(status.get(g), cache.get(g), now))
    subs = subjects(conn, floor, cache, now)
    conn.close()
    return subs, dead, len(gone)


def counts(subs):
    by = {}
    for s in subs.values():
        by[s["kind"]] = by.get(s["kind"], 0) + 1
    return by


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("cmd", nargs="?", default="dry-run", choices=["dry-run", "publish", "tick", "profile"])
    ap.add_argument("--db", default=DB_PATH)
    ap.add_argument("--out", default=DRY_RUN_PATH)
    ap.add_argument("--floor", type=int, default=FLOOR_BOOSTERS)
    ap.add_argument("--initial", action="store_true", help="the first batch: lifts the per-run cap once")
    a = ap.parse_args(argv)
    now = int(time.time())
    if a.cmd != "dry-run" and DRY_RUN:
        if a.cmd == "tick":
            return 0                    # wired into the tick before Reed's go: a silent no-op
        sys.exit(f"DRY_RUN is True: {a.cmd} publishes, and waits on Reed's go")
    if a.cmd == "profile":
        return publish_profile(now)
    if a.cmd != "tick":
        return run(a, now)
    try:
        code = run(a, now)
    except SystemExit as e:
        if e.code not in (None, 0):
            alert(str(e.code), now)
        raise
    except Exception as e:
        alert(f"the run crashed: {e!r}"[:300], now)
        raise
    if code:
        alert("the relay did not take every batch (FAILED part-way)", now)
    return code


def run(a, now):
    """One dry run, publish or tick, after main's DRY_RUN gate; a tick's
    refusals and failures are main's to alert on."""
    state = load_state()
    if a.cmd == "tick":
        if now - state["last_run"] < TICK_EVERY:
            return 0
        if not state["published"]:
            print("assertions: nothing published yet; the first batch is `publish --initial`")
            return 0

    subs, dead, gone = compute(a.db, a.floor, now)
    publish_, withdraw = plan(subs, state["published"])

    if a.cmd == "dry-run":
        os.makedirs(os.path.dirname(a.out), exist_ok=True)
        with open(a.out, "w") as f:
            for _, t, _ in publish_:
                f.write(json.dumps(template(t, now), separators=(",", ":")) + "\n")
            for i in range(0, len(withdraw), WITHDRAW_BATCH):
                f.write(json.dumps(deletion(withdraw[i:i + WITHDRAW_BATCH], now), separators=(",", ":")) + "\n")
        with open(os.path.join(os.path.dirname(a.out), "profile.jsonl"), "w") as f:
            for e in profile_events(now):
                f.write(json.dumps(e, ensure_ascii=False) + "\n")
        why = check_caps(publish_, withdraw, state, len(subs), a.initial)
        print(f"[dry-run] dead feeds left out {dead} of {gone} our read found gone")
        print(f"[dry-run] subjects {counts(subs)}; would publish {len(publish_)}, withdraw {len(withdraw)}; wrote {a.out}")
        if why:
            print(f"[dry-run] a real run would refuse: {why}")
        return 0

    why = check_caps(publish_, withdraw, state, len(subs), a.initial)
    if why:
        sys.exit(f"assertions: refused, nothing signed: {why}")
    ok = True
    if publish_ or withdraw:
        ok = publish(publish_, withdraw, state, load_key()[0], now)
        print(f"assertions: {'published' if ok else 'FAILED part-way:'} {len(publish_)} changed, "
              f"{len(withdraw)} withdrawn; {len(state['published'])} on the relay")
    if ok:
        state["last_run"] = now
        save_json(STATE_PATH, state)
        clear_alert()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
