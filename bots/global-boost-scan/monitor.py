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

Rules (each backtested over the whole index before it went in):

- `one_shot_burst`: BURST_MIN or more boosts on one show within BURST_WINDOW,
  each from a key that has signed no other boost in the index (a throwaway
  key). Backtest 2026-12-19 over 46,359 boosts: at 8 within 3h it flags the
  ITDV burst and nothing else; at 5 it starts flagging real listeners.

An incident is recorded in `monitor_incidents` and reported once; a later
boost that extends the same burst (same show, within BURST_WINDOW of its last
boost) is folded into it without a second issue. The github agent sees an
issue's open and close but not a later comment, so everything goes in the body.
Excluded and duplicate boosts take no part: an excluded one is already handled.
"""
import json
import os
import pwd
import subprocess
import time

import db

ALERT_REPO = "ReedBTC/onlyboosts-alerts"
LABEL = "boost-monitor"
SITE = "https://onlyboosts.social"
BURST_MIN = 8
BURST_WINDOW = 3 * 3600
LOOKBACK = 48 * 3600     # how far back each tick looks; a late-arriving note still lands


def one_shot_bursts(conn, now, lookback=LOOKBACK, window=BURST_WINDOW, minimum=BURST_MIN):
    """[[row, ...], ...]: each a maximal run of one-shot-key boosts on one show,
    consecutive boosts at most `window` apart, at least `minimum` boosts inside
    some `window`, created in the last `lookback`. A key's count is over every
    non-duplicate boost, excluded ones too: a throwaway key is throwaway
    whether or not its note was taken down."""
    eg = db.effective_guid("b")
    rows = conn.execute(f"""
        WITH k AS (SELECT booster_pubkey, COUNT(*) n FROM boosts
                   WHERE dup_of IS NULL GROUP BY booster_pubkey)
        SELECT b.event_id, b.booster_pubkey, b.created_at, b.sats, b.message,
               b.amount_source, b.client_id, b.item_guid, {eg} AS guid
        FROM boosts b JOIN k ON k.booster_pubkey = b.booster_pubkey AND k.n = 1
        WHERE b.created_at >= ? AND {db.not_excluded('b')} AND {eg} IS NOT NULL
        ORDER BY guid, b.created_at""", (now - lookback,)).fetchall()
    by = {}
    for r in rows:
        by.setdefault(r["guid"], []).append(r)
    out = []
    for lst in by.values():
        run = [lst[0]]
        for r in lst[1:] + [None]:
            if r is not None and r["created_at"] - run[-1]["created_at"] <= window:
                run.append(r)
                continue
            i = 0
            dense = False
            for j in range(len(run)):
                while run[j]["created_at"] - run[i]["created_at"] > window:
                    i += 1
                if j - i + 1 >= minimum:
                    dense = True
                    break
            if dense:
                out.append(run)
            run = [r] if r is not None else []
    return out


def _known(conn, guid, start, window=BURST_WINDOW):
    """The stored incident this burst continues, if any."""
    return conn.execute(
        "SELECT * FROM monitor_incidents WHERE rule='one_shot_burst' AND podcast_guid=? "
        "AND last_ts >= ? ORDER BY opened_at DESC LIMIT 1",
        (guid, start - window)).fetchone()


def _title(conn, table, key_col, key):
    r = conn.execute(f"SELECT title FROM {table} WHERE {key_col}=?", (key,)).fetchone()
    return (r[0] if r else None) or key


def report(conn, run):
    """(title, body) for one burst, every detail in the body."""
    guid = run[0]["guid"]
    show = _title(conn, "shows", "podcast_guid", guid)
    t0, t1 = run[0]["created_at"], run[-1]["created_at"]
    fmt = lambda t: time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(t))  # noqa: E731
    sats = sum(r["sats"] or 0 for r in run)
    src = {}
    for r in run:
        src[r["amount_source"] or "unknown"] = src.get(r["amount_source"] or "unknown", 0) + 1
    clients = {}
    for r in run:
        clients[r["client_id"] or "unknown"] = clients.get(r["client_id"] or "unknown", 0) + 1
    items = {}
    whole = 0      # boosts on the show or album itself, no episode named
    for r in run:
        if r["item_guid"]:
            items[r["item_guid"]] = items.get(r["item_guid"], 0) + 1
        else:
            whole += 1
    receipts = src.get("zap_receipt", 0)
    evidence = (f"**{receipts} of {len(run)}** carry a figure read off a zap receipt; "
                f"the other {len(run) - receipts} are the note's own claim "
                f"({', '.join(f'{k}: {v}' for k, v in sorted(src.items()) if k != 'zap_receipt') or 'none'}).")
    lines = [
        f"**{len(run)} boosts on {show}**, each from a key that has signed no other boost "
        f"in the index, between {fmt(t0)} and {fmt(t1)}; {sats:,} sats claimed.",
        "",
        "Nothing has been hidden. To take these down, tell OB-back; an exclusion goes "
        "through `excludes.json` with a reason.",
        "",
        "## Sats Evidence",
        evidence,
        "",
        "## Where",
        f"- Show: [{show}]({SITE}/show/{guid})",
    ]
    for item, n in sorted(items.items(), key=lambda x: -x[1]):
        lines.append(f"- Episode: [{_title(conn, 'episodes', 'item_guid', item)}]"
                     f"({SITE}/episode/{item}) ({n})")
    if whole:
        lines.append(f"- The show or album itself, no episode named ({whole})")
    lines += ["", "## Apps", *(f"- {k}: {v}" for k, v in sorted(clients.items(), key=lambda x: -x[1])),
              "", "## Messages"]
    msgs = {}
    for r in run:
        m = (r["message"] or "").strip().replace("\n", " ")[:120] or "(none)"
        msgs[m] = msgs.get(m, 0) + 1
    lines += [f"- {m!r} x{n}" for m, n in sorted(msgs.items(), key=lambda x: -x[1])[:15]]
    lines += ["", "<details><summary>Event ids</summary>", "", "```",
              *(r["event_id"] for r in run), "```", "</details>", "",
              f"Rule `one_shot_burst`: {BURST_MIN}+ throwaway-key boosts on one show within "
              f"{BURST_WINDOW // 3600}h. Opened by the OnlyBoosts collector (bots/global-boost-scan/monitor.py)."]
    title = f"[boost-monitor] {len(run)} throwaway-key boosts on {show} ({fmt(t0)[:10]})"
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
    for burst in one_shot_bursts(conn, now):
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
                     "event_ids, issue_url, opened_at) VALUES ('one_shot_burst',?,?,?,?,?,?)",
                     (guid, t0, t1, json.dumps(sorted(ids)), url, now))
        conn.commit()
        log(f"  boost monitor: {title} → {url}")
        new += 1
    return new
