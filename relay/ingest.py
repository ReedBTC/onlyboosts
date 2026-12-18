#!/usr/bin/env python3
"""
Forced command for ai71's relay key (~/.ssh/authorized_keys on the VPS):

    restrict,command="/home/reed/strfry/onlyboosts/ingest.py" ssh-ed25519 … relay-feed@ai71

The key can do these six things and nothing else; the verb is the whole of
the SSH command line (`ssh relay-ingest import`).

  import      stdin: signed events, one per line. Kind 1 only (the collector
              sends boosts); strfry import verifies every signature.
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
