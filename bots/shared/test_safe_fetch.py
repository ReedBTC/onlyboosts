#!/usr/bin/env python3
"""safe_fetch: third-party URLs never reach the LAN, the box or a metadata
service, and never pull an unbounded body.
Run: python3 test_safe_fetch.py  (from this directory). `--offline` skips the
live fetches of public feeds at the end.

What it holds:
  * only http and https, before any connection and on every redirect hop;
  * every non-public range is refused, in every spelling the resolver takes
    (decimal, octal, hex, short-form, IPv4-mapped v6, 6to4, NAT64);
  * a name with ANY non-public address is refused (a split answer);
  * the socket goes to the address that was vetted, not to a second lookup;
  * a redirect to a non-public address is refused; redirects are capped;
  * the body cap and the wall-clock deadline hold, streamed or not;
  * real public feeds still come through.
"""
import http.server
import os
import socket
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import requests                  # noqa: E402
import safe_fetch as sf          # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


def refused(url, **kw):
    try:
        sf.get(url, timeout=3, **kw)
    except sf.UnsafeURL:
        return True
    except Exception as e:
        print(f"        ({url}: {type(e).__name__}: {e})")
        return False
    return False


print("schemes")
for u in ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x",
          "ftp://example.com/", "gopher://example.com/", "vbscript:x", "", "http:///nohost"]:
    check(refused(u), f"refused {u!r}")

print("blocked ranges, by address")
for ip in ["127.0.0.1", "10.0.0.1", "172.16.5.5", "192.168.1.2", "169.254.169.254",
           "100.64.0.1", "100.127.255.254", "0.0.0.0", "224.0.0.1", "239.255.255.250",
           "240.0.0.1", "255.255.255.255", "198.18.0.1",
           "::1", "::", "fe80::1", "fc00::1", "fd00:ec2::254", "ff02::1",
           "::ffff:127.0.0.1", "::ffff:192.168.1.2", "::ffff:169.254.169.254",
           "2002:c0a8:0102::1", "2002:7f00:1::", "64:ff9b::c0a8:102", "64:ff9b::7f00:1",
           "2001:db8::1", "2001::1"]:
    check(sf.blocked(ip), f"blocked {ip}")
for ip in ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:1.1.1.1",
           "64:ff9b::101:101"]:
    check(not sf.blocked(ip), f"allowed {ip}")

print("blocked ranges, through the resolver's spellings")
for u in ["http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://017700000001/",
          "http://127.1/", "http://0/", "http://localhost/", "http://[::1]/",
          "http://[::ffff:127.0.0.1]/", "http://[::ffff:7f00:1]/", "http://192.168.1.2:8000/",
          "http://169.254.169.254/latest/meta-data/", "http://[fd00:ec2::254]/",
          "https://100.64.0.1/", "http://3232235778/"]:
    check(refused(u), f"refused {u}")

print("a split answer is refused, whatever order")
real = socket.getaddrinfo


def fake_gai(answers):
    def gai(host, port, *a, **kw):
        if host == "split.test":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in answers]
        return real(host, port, *a, **kw)
    return gai


for answers in (["93.184.216.34", "10.0.0.5"], ["10.0.0.5", "93.184.216.34"]):
    socket.getaddrinfo = fake_gai(answers)
    try:
        check(refused("http://split.test/"), f"refused split.test -> {answers}")
    finally:
        socket.getaddrinfo = real


# ── a local server, and `blocked` loosened to let 127.0.0.1 alone through ────
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        p = self.path
        if p == "/ok":
            body = b"<rss>hello</rss>"
            self.send_response(200); self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body)
        elif p.startswith("/to/"):
            self.send_response(302); self.send_header("Location", p[4:])
            self.send_header("Content-Length", "0"); self.end_headers()
        elif p == "/loop":
            self.send_response(302); self.send_header("Location", "/loop")
            self.send_header("Content-Length", "0"); self.end_headers()
        elif p == "/big":
            self.send_response(200); self.end_headers()
            try:
                for _ in range(64):
                    self.wfile.write(b"x" * 65536)
            except Exception:
                pass
        elif p == "/slow":
            self.send_response(200); self.end_headers()
            try:
                for _ in range(40):
                    self.wfile.write(b"x" * 100); self.wfile.flush(); time.sleep(0.1)
            except Exception:
                pass
        elif p == "/stall":
            time.sleep(3)
            self.send_response(200); self.end_headers()


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{srv.server_address[1]}"
orig_blocked = sf.blocked
seen = []


def test_blocked(ip):
    seen.append(str(ip))
    return False if str(ip) == "127.0.0.1" else orig_blocked(ip)


sf.blocked = test_blocked
try:
    print("the local server, with 127.0.0.1 alone let through")
    r = sf.get(f"{base}/ok", timeout=5)
    check(r.status_code == 200 and r.content == b"<rss>hello</rss>", "plain fetch works")

    print("redirects")
    check(refused(f"{base}/to/http://127.0.0.2:{srv.server_address[1]}/ok"),
          "a redirect to another loopback address is refused")
    check(refused(f"{base}/to/http://192.168.1.2/"), "a redirect to the LAN is refused")
    check(refused(f"{base}/to/http://169.254.169.254/"), "a redirect to metadata is refused")
    check(refused(f"{base}/to/file:///etc/passwd"), "a redirect to file: is refused")
    check(refused(f"{base}/to/ftp://example.com/"), "a redirect to ftp: is refused")
    r = sf.get(f"{base}/to/{base}/ok", timeout=5)
    check(r.status_code == 200 and r.content.startswith(b"<rss>"), "a redirect to a vetted host is followed")
    try:
        sf.get(f"{base}/loop", timeout=5)
        check(False, "a redirect loop stops")
    except requests.TooManyRedirects:
        check(True, f"a redirect loop stops at {sf.MAX_REDIRECTS}")

    print("pinning: one lookup per connection, the socket on its answer")
    calls = []

    def counting(host, port, *a, **kw):
        if host == "pin.test":
            calls.append(host)
            ip = "127.0.0.1" if len(calls) == 1 else "10.9.9.9"   # a rebinding answer
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]
        return real(host, port, *a, **kw)

    socket.getaddrinfo = counting
    try:
        r = sf.get(f"http://pin.test:{srv.server_address[1]}/ok", timeout=5)
        check(r.status_code == 200 and len(calls) == 1,
              "the vetted answer is the one connected to (one lookup)")
        check(r.request.headers.get("Host", "").startswith("pin.test")
              or r.request.url.startswith("http://pin.test"), "Host stays the name")
        calls.clear(); calls.append("first")            # the next lookup answers 10.9.9.9
        check(refused(f"http://pin.test:{srv.server_address[1]}/ok"),
              "a later answer naming a private address is refused")
    finally:
        socket.getaddrinfo = real

    print("size cap")
    try:
        sf.get(f"{base}/big", timeout=5, max_bytes=1_000_000)
        check(False, "a non-streamed body over the cap raises")
    except sf.TooLarge:
        check(True, "a non-streamed body over the cap raises TooLarge")
    try:
        r = sf.get(f"{base}/big", timeout=5, stream=True, max_bytes=1_000_000)
        for _ in r.iter_content(65536):
            pass
        check(False, "a streamed body over the cap raises")
    except sf.TooLarge:
        check(True, "a streamed body over the cap raises TooLarge")
    r = sf.get(f"{base}/big", timeout=5, stream=True, max_bytes=1_000_000)
    got = 0
    for c in r.iter_content(65536):
        got += len(c)
        if got >= 500_000:
            break
    r.close()
    check(got >= 500_000, "a caller that stops under the cap is unaffected")

    print("time")
    t = time.monotonic()
    try:
        sf.get(f"{base}/slow", timeout=5, deadline=1)
        check(False, "a trickling body past the deadline raises")
    except sf.DeadlineExceeded:
        check(time.monotonic() - t < 3, "a trickling body past the deadline raises DeadlineExceeded")
    try:
        sf.get(f"{base}/stall", timeout=(2, 1))
        check(False, "a stalled server times out")
    except requests.Timeout:
        check(True, "a stalled server hits the read timeout")
finally:
    sf.blocked = orig_blocked
    srv.shutdown()

print("no proxy from the environment")
os.environ["HTTP_PROXY"] = os.environ["HTTPS_PROXY"] = "http://127.0.0.1:9"
try:
    s = sf.Session()
    check(s.trust_env is False, "trust_env is off")
finally:
    del os.environ["HTTP_PROXY"], os.environ["HTTPS_PROXY"]

print("relay sockets")
for u in ["ws://127.0.0.1:4848", "wss://192.168.1.2/", "ws://[::ffff:10.0.0.1]/", "ws://2130706433/",
          "http://relay.example/", "wss:///nohost"]:
    try:
        sf.relay_socket(u, 2)
        check(False, f"relay {u} refused")
    except sf.UnsafeURL:
        check(True, f"relay {u} refused")
socket.getaddrinfo = fake_gai(["93.184.216.34", "192.168.1.2"])
try:
    try:
        sf.relay_socket("wss://split.test/", 2)
        check(False, "relay name resolving into the LAN refused")
    except sf.UnsafeURL:
        check(True, "relay name resolving into the LAN refused")
finally:
    socket.getaddrinfo = real

if "--offline" not in sys.argv:
    print("live: a real relay through the vetted socket")
    import collector_common
    got = collector_common.query_relay("wss://nos.lol", {"kinds": [1], "limit": 5}, max_wall_seconds=20)
    check(len(got) > 0, f"wss://nos.lol answered {len(got)} event(s)")
    print("live: real public feeds")
    # Feeds the collector really fetches (shows.feed_url, 2026-12-10); anchor.fm
    # redirects, so it also exercises a vetted public hop.
    for u in ["https://anchor.fm/s/d48d2ca8/podcast/rss",
              "https://feeds.fountain.fm/iRF1LUYJvhuQeaPjEirQ",
              "https://feeds.wavlake.com/v1/album/naddr1qqjrqc3cvdnrgc3j95crvc3k956rswfk95uxyenz94snsdp3v9nrgctyxy6rjq3qltvqkaz3kqlksm7eujrmqkmfcpxgpr3x58dk2hjeur3fdfwf7nwsxpqqqzz4kepklxv",
              "https://serve.podhome.fm/rss/04b078f9-b3e8-4363-a576-98e668231306"]:
        try:
            r = sf.get(u, timeout=(10, 30), stream=True)
            n = 0
            for c in r.iter_content(65536):
                n += len(c)
                if n > 2_000_000:
                    break
            r.close()
            print(f"        {r.status_code} {n:>9,} bytes {u}")
            check(r.status_code == 200 and n > 0, f"live fetch {u}")
        except requests.RequestException as e:
            check(False, f"live fetch {u}: {type(e).__name__}: {e}")

if failures:
    print(f"\n{len(failures)} FAILED"); sys.exit(1)
print("\nall passed")
