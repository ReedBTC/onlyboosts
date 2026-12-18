#!/usr/bin/env python3
"""
Keeps relay.onlyboosts.social in step with the collector's index, and backs it up.

    onlyboosts_relay_feed.py feed [--dry-run]   every 2 minutes (onlyboosts-relay-feed.timer)
    onlyboosts_relay_feed.py backup             daily (onlyboosts-relay-backup.timer)

feed, each run:
  1. new boosts: rows past the rowid watermark with excluded = 0 go to the relay
     as originally signed. rowid only grows: the collector never deletes.
     One created inside LIVE_WINDOW is first sent as an ordinary EVENT over the
     relay's websocket, so open subscriptions (the site's instant feed) get it
     live; `strfry import` stores without telling anyone (Reed, 2026-12-14).
     What the relay does not answer OK true for (the write policy's refusals,
     its rate limits, a dead socket), and everything older, goes in by
     `strfry import`, which runs no write policy and verifies every signature.
  2. the exclusion set: an id newly excluded is deleted from the relay; an id
     no longer excluded is imported. What the site hides, the relay drops.
  3. excludes.json: pushed when its hash changes, so the write policy refuses
     public writes the same way the collector would.
It reads the collector's database read-only and never takes the pipeline lock.

The VPS side is relay/ingest.py, a forced command on the `relay-ingest` key
(~/.ssh/config). A failed push is retried next run from the same watermark;
the run exits non-zero (and the unit's OnFailure alert fires) only when nothing
has gone through for STALE_AFTER seconds.

backup: both relays' full exports into ~/backups/relay-onlyboosts, gzipped,
14 days kept. relay.mynostr.app's is taken until that relay is shut down.
Blossom's data directory (blossom.onlyboosts.social, Reed's nsite, 2026-12-18)
goes beside them as blossom-<day>.tar.gz.
"""
import argparse
import gzip
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tarfile
import time
from datetime import datetime, timezone

import websocket

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
DB = os.path.join(REPO, "bots", "global-boost-scan", "data", "onlyboosts.db")
EXCLUDES = os.path.join(REPO, "excludes.json")
STATE = os.path.join(HERE, "state.json")
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "relay-ingest"]
BACKUP_DIR = os.path.expanduser("~/backups/relay-onlyboosts")
KEEP_DAYS = 14
BATCH = 5000
STALE_AFTER = 1800
RELAY = "wss://relay.onlyboosts.social"
LIVE_WINDOW = 3600       # older boosts are no one's live news; they skip the socket
LIVE_MAX = 300           # the policy allows 600 events an hour from one address
LIVE_WAIT = 30


def log(msg):
    print(msg, flush=True)


def load_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def save_state(state):
    tmp = STATE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f, indent=1, sort_keys=True)
    os.replace(tmp, STATE)


def remote(verb, data=b"", timeout=300):
    """Run one verb on the VPS; (ok, stderr text)."""
    try:
        p = subprocess.run(SSH + [verb], input=data, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return False, f"{verb}: timed out after {timeout}s"
    err = p.stderr.decode("utf-8", "replace")
    return p.returncode == 0, err


def send_live(events, timeout=LIVE_WAIT):
    """Publish signed events over the relay's websocket; the set of ids the relay
    answered OK true for (a duplicate is OK true too). Never raises: a socket
    that fails leaves the rest unanswered, and those go in by import."""
    ok, why = set(), {}
    if not events:
        return ok
    deadline = time.monotonic() + timeout
    try:
        ws = websocket.create_connection(RELAY, timeout=15)
    except Exception as e:
        log(f"live: could not connect ({e.__class__.__name__}); importing instead")
        return ok
    try:
        for ev in events:
            ws.send(json.dumps(["EVENT", ev], separators=(",", ":")))
        waiting = {ev["id"] for ev in events}
        while waiting and time.monotonic() < deadline:
            ws.settimeout(max(1, deadline - time.monotonic()))
            msg = json.loads(ws.recv())
            if msg[:1] == ["OK"] and len(msg) >= 3 and msg[1] in waiting:
                waiting.discard(msg[1])
                if msg[2] is True:
                    ok.add(msg[1])
                else:
                    reason = str(msg[3] if len(msg) > 3 else "").split(":")[0] or "refused"
                    why[reason] = why.get(reason, 0) + 1
    except Exception as e:
        log(f"live: socket ended early ({e.__class__.__name__})")
    finally:
        try:
            ws.close()
        except Exception:
            pass
    if why:
        log("live: refused " + ", ".join(f"{n} {r}" for r, n in sorted(why.items())))
    return ok


def summary(err):
    """strfry's own counting line(s), without its log preamble."""
    keep = [l.split("| ", 1)[-1] for l in err.splitlines()
            if "ingest:" in l or "Writer:" in l or "Rejected" in l or "Deleting" in l
            or "deleted" in l.lower() or "error" in l.lower()]
    return "; ".join(keep[-4:]) or "(no summary)"


def feed(args):
    state = load_state()
    if state is None:
        sys.exit("no state.json: bootstrap it first (see bots/relay-feed/README.md)")
    conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=30, isolation_level=None)
    conn.execute("BEGIN")       # one snapshot: the watermark must not skip a row

    excluded_now = {r[0] for r in conn.execute("SELECT event_id FROM boosts WHERE excluded = 1")}
    excluded_before = set(state["excluded"])
    newly_excluded = sorted(excluded_now - excluded_before)
    unexcluded = sorted(excluded_before - excluded_now)

    rows = conn.execute(
        "SELECT rowid, raw_json, created_at FROM boosts WHERE rowid > ? AND excluded = 0 "
        "AND raw_json IS NOT NULL ORDER BY rowid LIMIT ?", (state["rowid"], BATCH)).fetchall()
    top = conn.execute("SELECT COALESCE(MAX(rowid), 0) FROM boosts").fetchone()[0]
    back = []
    if unexcluded:
        q = ",".join("?" * len(unexcluded))
        back = [r[0] for r in conn.execute(
            f"SELECT raw_json FROM boosts WHERE excluded = 0 AND raw_json IS NOT NULL "
            f"AND event_id IN ({q})", unexcluded)]
    with open(EXCLUDES, "rb") as f:
        excludes_raw = f.read()
    excludes_sha = hashlib.sha256(excludes_raw).hexdigest()
    conn.execute("COMMIT")
    conn.close()

    todo = []
    if excludes_sha != state.get("excludes_sha"):
        todo.append("excludes.json changed")
    if newly_excluded:
        todo.append(f"{len(newly_excluded)} newly excluded")
    if rows or back:
        todo.append(f"{len(rows)} new, {len(back)} no longer excluded")
    if not todo:
        # rows past the watermark that are all excluded or blobless: just move on
        if top > state["rowid"]:
            state["rowid"] = top
            if not args.dry_run:
                save_state(state)
        return check_stale(state, ok=True)
    log("to do: " + ", ".join(todo))
    if args.dry_run:
        fresh = sum(1 for r in rows if r[2] >= int(time.time()) - LIVE_WINDOW)
        log(f"  would send {min(fresh, LIVE_MAX)} live, import the rest")
        for r in rows[:3]:
            log(f"  rowid {r[0]}")
        log(f"  would delete {newly_excluded[:5]}{' …' if len(newly_excluded) > 5 else ''}")
        return 0

    ok_all = True
    if excludes_sha != state.get("excludes_sha"):
        ok, err = remote("excludes", excludes_raw, timeout=60)
        log(f"excludes.json: {'pushed' if ok else 'FAILED'} {summary(err) if not ok else ''}")
        if ok:
            state["excludes_sha"] = excludes_sha
        ok_all &= ok

    if newly_excluded:
        ok, err = remote("delete", ("\n".join(newly_excluded) + "\n").encode())
        log(f"delete {len(newly_excluded)}: {'ok' if ok else 'FAILED'}: {summary(err)}")
        if ok:
            excluded_before |= set(newly_excluded)
        ok_all &= ok

    if back:
        ok, err = remote("import", ("\n".join(back) + "\n").encode())
        log(f"import {len(back)} no longer excluded: {'ok' if ok else 'FAILED'}: {summary(err)}")
        if ok:
            excluded_before -= set(unexcluded)
        ok_all &= ok
    elif unexcluded:
        excluded_before -= set(unexcluded)   # gone from the index: nothing to send

    if rows:
        cutoff = int(time.time()) - LIVE_WINDOW
        fresh = [json.loads(r[1]) for r in rows if r[2] >= cutoff][-LIVE_MAX:]
        live = send_live(fresh)
        if fresh:
            log(f"live: {len(live)} of {len(fresh)} sent as EVENTs")
        rest = [r for r in rows if json.loads(r[1]).get("id") not in live]
        ok, err = True, ""
        if rest:
            ok, err = remote("import", ("\n".join(r[1] for r in rest) + "\n").encode())
            log(f"import {len(rest)} new (rowid {rows[0][0]}..{rows[-1][0]}): "
                f"{'ok' if ok else 'FAILED'}: {summary(err)}")
        if ok:
            state["rowid"] = rows[-1][0] if len(rows) == BATCH else max(top, rows[-1][0])
        ok_all &= ok
    elif top > state["rowid"]:
        state["rowid"] = top

    state["excluded"] = sorted(excluded_before)
    return check_stale(state, ok_all)


def check_stale(state, ok):
    now = int(time.time())
    if ok:
        state["last_ok"] = now
    save_state(state)
    if not ok and now - state.get("last_ok", now) > STALE_AFTER:
        log(f"nothing has reached the relay for {(now - state['last_ok']) // 60} minutes")
        return 1
    return 0


def backup_blossom(day):
    """Blossom's blobs and index as one tar; a tar without its index is a failure."""
    path = os.path.join(BACKUP_DIR, f"blossom-{day}.tar.gz")
    tmp = path + ".tmp"
    with gzip.open(tmp, "wb", compresslevel=6) as out:
        p = subprocess.run(SSH + ["blossom-export"], stdin=subprocess.DEVNULL,
                           capture_output=True, timeout=600)
        out.write(p.stdout)
    names, members = [], []
    if p.returncode == 0:
        try:
            with tarfile.open(tmp, "r:gz") as t:
                members = t.getmembers()
                names = [m.name for m in members]
        except tarfile.TarError:
            pass
    if p.returncode or "data/sqlite.db" not in names:
        os.unlink(tmp)
        log(f"blossom: backup FAILED (exit {p.returncode}): {summary(p.stderr.decode('utf-8', 'replace'))}")
        return False
    os.replace(tmp, path)
    blobs = sum(1 for m in members if m.isfile() and m.name.startswith("data/blobs/")
                and not m.name.startswith("data/blobs/.tmp/"))
    log(f"blossom: {blobs} blob(s), {os.path.getsize(path) // 1024} KB -> {path}")
    return True


def backup(args):
    os.makedirs(BACKUP_DIR, exist_ok=True)
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    failed = False
    for verb, name in (("export", "onlyboosts"), ("export-old", "mynostr")):
        path = os.path.join(BACKUP_DIR, f"{name}-{day}.jsonl.gz")
        tmp = path + ".tmp"
        count = 0
        with gzip.open(tmp, "wb", compresslevel=6) as out:
            p = subprocess.Popen(SSH + [verb], stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            for line in p.stdout:
                if count == 0:
                    json.loads(line)          # a real event, not an error message
                out.write(line)
                count += 1
            err = p.stderr.read().decode("utf-8", "replace")
            rc = p.wait(timeout=600)
        if rc or count == 0:
            os.unlink(tmp)
            log(f"{name}: backup FAILED (exit {rc}, {count} events): {summary(err)}")
            failed = True
            continue
        os.replace(tmp, path)
        log(f"{name}: {count} events, {os.path.getsize(path) // 1024} KB -> {path}")
    if not backup_blossom(day):
        failed = True
    cutoff = time.time() - KEEP_DAYS * 86400
    for f in os.listdir(BACKUP_DIR):
        p = os.path.join(BACKUP_DIR, f)
        if f.endswith((".jsonl.gz", ".tar.gz")) and os.path.getmtime(p) < cutoff:
            os.unlink(p)
            log(f"pruned {f}")
    return 1 if failed else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["feed", "backup"])
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    sys.exit(feed(args) if args.mode == "feed" else backup(args))


if __name__ == "__main__":
    main()
