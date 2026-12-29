#!/usr/bin/env python3
"""
Forced command for ai71's relay key (~/.ssh/authorized_keys on the VPS):

    restrict,command="/home/reed/strfry/onlyboosts/ingest.py" ssh-ed25519 … relay-feed@ai71

The key can do these seven things and nothing else; the verb is the whole of
the SSH command line (`ssh relay-ingest import`).

  import      stdin: signed events, one per line. Kind 1 only (the collector
              sends boosts); strfry import verifies every signature.
  import-stats  stdin: signed events from the NIP-85 stats key (STATS_PUBKEY),
              one per line: kind 30385, and kind 5 whose every target is an
              `a` tag naming one of that key's 30385s. One line of anything else
              and nothing is imported. Exits non-zero unless strfry took every
              line (or already had it), so the sender's state stays true.
  delete      stdin: event ids, one per line, 64 hex each. Deleted by id.
  excludes    stdin: the repo's excludes.json. Checked, then swapped in beside
              policy.py, whose mtime check reloads it.
  export      the new relay's every event, as JSONL on stdout (the backup).
  export-old  the same for relay.mynostr.app's strfry, until it is shut down.
  blossom-export  blossom.onlyboosts.social's data directory (blobs and its
              SQLite index), as an uncompressed tar on stdout (the backup).

Source of record: ReedBTC/onlyboosts relay/ingest.py; the feed that calls it
is bots/relay-feed/.
"""
import json
import os
import re
import subprocess
import sys

DOCKER = "/usr/bin/docker"
NEW = "strfry-onlyboosts"
OLD = "strfry"
BLOSSOM = "blossom-onlyboosts"
POLICY_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "policy")
HEX64 = re.compile(r"[0-9a-f]{64}")
MAX_EXCLUDES_BYTES = 5 * 1024 * 1024
DELETE_BATCH = 200
#: The NIP-85 all-time stats key; the same constant as policy.py's STATS_PUBKEY
#: (relay/test_policy.py holds the two equal).
STATS_PUBKEY = "99f021997d6c4befcbe64ce98b635cb7d45eba888f68b0e1466b56a34f99c943"
#: The summary strfry prints when the import is done. Its Writer prints the same
#: words after each commit ("Committed 4818. Processed 5000 lines. 4818 added"),
#: so only the "Done." line is the whole import (2026-12-29: the first batch's
#: 5,000 were all stored, and the first commit's line read as 182 missing).
IMPORTED = re.compile(rb"Done\. Processed (\d+) lines?\. (\d+) added, (\d+) rejected, (\d+) dups")


def strfry(container, *args, **kw):
    return subprocess.run([DOCKER, "exec", "-i", container, "/app/strfry", *args], **kw)


def do_import():
    lines, refused = [], 0
    for line in sys.stdin.buffer:
        try:
            ev = json.loads(line)
            ok = isinstance(ev, dict) and ev.get("kind") == 1
        except ValueError:
            ok = False
        if ok:
            lines.append(line if line.endswith(b"\n") else line + b"\n")
        else:
            refused += 1
    if refused:
        sys.stderr.write(f"ingest: refused {refused} line(s) that were not kind 1 events\n")
    if not lines:
        return 0
    return strfry(NEW, "import", input=b"".join(lines)).returncode


def stats_event_ok(ev):
    """A 30385 from the stats key, or its kind-5 withdrawal: `a` tags naming the
    key's own 30385 coordinates, a `k` tag, nothing that deletes by id."""
    if not isinstance(ev, dict) or ev.get("pubkey") != STATS_PUBKEY:
        return False
    if ev.get("kind") == 30385:
        return True
    if ev.get("kind") != 5:
        return False
    tags = ev.get("tags")
    if not isinstance(tags, list) or not tags:
        return False
    prefix, targets = f"30385:{STATS_PUBKEY}:", 0
    for t in tags:
        if not isinstance(t, list) or not t or not all(isinstance(x, str) for x in t):
            return False
        if t[0] == "a" and len(t) >= 2 and t[1].startswith(prefix):
            targets += 1
        elif t[0] != "k":
            return False
    return targets > 0


def do_import_stats():
    lines = []
    for n, line in enumerate(sys.stdin.buffer, 1):
        try:
            ok = stats_event_ok(json.loads(line))
        except ValueError:
            ok = False
        if not ok:
            sys.stderr.write(f"ingest: line {n} is not a stats-key assertion, nothing imported\n")
            return 2
        lines.append(line if line.endswith(b"\n") else line + b"\n")
    if not lines:
        return 0
    p = strfry(NEW, "import", input=b"".join(lines), capture_output=True)
    m = IMPORTED.search(p.stderr)
    sys.stderr.write((m.group(0) if m else p.stderr[-300:]).decode("utf-8", "replace") + "\n")
    if p.returncode or not m:
        return p.returncode or 3
    seen, added, rejected, dups = map(int, m.groups())
    return 0 if seen == len(lines) and rejected == 0 and added + dups == seen else 3


def do_delete():
    ids = []
    for line in sys.stdin:
        v = line.strip().lower()
        if not v:
            continue
        if not HEX64.fullmatch(v):
            sys.stderr.write(f"ingest: not an event id, nothing deleted: {v[:80]!r}\n")
            return 2
        ids.append(v)
    for i in range(0, len(ids), DELETE_BATCH):
        flt = json.dumps({"ids": ids[i:i + DELETE_BATCH]}, separators=(",", ":"))
        rc = strfry(NEW, "delete", "--filter=" + flt, stdin=subprocess.DEVNULL).returncode
        if rc:
            return rc
    sys.stderr.write(f"ingest: delete asked for {len(ids)} id(s)\n")
    return 0


def do_excludes():
    raw = sys.stdin.buffer.read(MAX_EXCLUDES_BYTES + 1)
    if len(raw) > MAX_EXCLUDES_BYTES:
        sys.stderr.write("ingest: excludes.json too large, kept the current one\n")
        return 2
    try:
        data = json.loads(raw)
        assert isinstance(data, dict)
        for key in ("shows", "episodes", "boosters", "boosts"):
            assert isinstance(data.get(key, []), list), key
    except (ValueError, AssertionError) as e:
        sys.stderr.write(f"ingest: excludes.json rejected, kept the current one: {e}\n")
        return 2
    tmp = os.path.join(POLICY_DIR, ".excludes.json.tmp")
    with open(tmp, "wb") as f:
        f.write(raw)
    os.chmod(tmp, 0o644)
    os.replace(tmp, os.path.join(POLICY_DIR, "excludes.json"))
    return 0


def main():
    verb = os.environ.get("SSH_ORIGINAL_COMMAND", "").strip()
    if verb == "import":
        return do_import()
    if verb == "import-stats":
        return do_import_stats()
    if verb == "delete":
        return do_delete()
    if verb == "excludes":
        return do_excludes()
    if verb == "export":
        return strfry(NEW, "export", stdin=subprocess.DEVNULL).returncode
    if verb == "export-old":
        return strfry(OLD, "export", stdin=subprocess.DEVNULL).returncode
    if verb == "blossom-export":
        # The files are root's inside the container, so tar runs there.
        return subprocess.run([DOCKER, "exec", BLOSSOM, "tar", "-C", "/app", "-cf", "-", "data"],
                              stdin=subprocess.DEVNULL).returncode
    sys.stderr.write(f"ingest: unknown command {verb[:40]!r}\n")
    return 1


if __name__ == "__main__":
    sys.exit(main())
