"""HTTP for URLs a third party chose: feed URLs, enclosures, boost links,
Fountain pages named in somebody's note.

Every one of those is an address an outsider writes. A feed's owner can point
its podroll, its publisher feed or its enclosure at http://192.168.1.2:8000/,
at the cloud metadata address, or at a name that resolves to 127.0.0.1, and a
bot on this box would fetch it from inside the LAN (2026-12-09 security
review, after the Primal worm). This module is the one way such a URL is
fetched:

  * http and https only;
  * the host is resolved HERE and every address it resolves to must be
    public (`blocked`): private, loopback, link-local (169.254.169.254
    included), CGNAT, unique-local v6 (fd00:ec2::254 included), multicast,
    unspecified, reserved, and the same ranges spelled as IPv4-mapped,
    6to4 or NAT64 v6. A name with ANY blocked address is refused outright;
    a split answer is how a rebinding attack starts;
  * the socket is opened to the address that was vetted, never to the name
    again, so DNS cannot answer differently between the check and the
    connection; TLS still verifies the certificate against the name (SNI and
    Host are the name's);
  * the check runs at CONNECT time, so every redirect hop and every new pooled
    connection is vetted; redirects are capped at MAX_REDIRECTS;
  * proxies from the environment are ignored (a proxy would be the thing
    vetted, not the target);
  * the body is capped at `max_bytes` (decompressed, so a gzip bomb stops
    too) and at a wall-clock `deadline`, on top of the caller's
    connect/read `timeout`. A non-streamed request is read through the same
    caps, so `.text` cannot pull an unbounded body.

The call shape is requests': `safe_fetch.Session()` for `requests.Session()`,
`safe_fetch.get(...)` for `requests.get(...)`. A refusal raises `UnsafeURL`, a
cap raises `TooLarge` or `DeadlineExceeded`; all three are
`requests.RequestException`, so a caller's existing failure path catches them.

First-party hosts (Podcast Index's API, Cloudflare's, our own site, the Alby
Hub) are not fetched through this: they are fixed in code or config, not
chosen by a stranger.
"""
import ipaddress
import socket
import ssl
import threading
import time
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter
from urllib3.connection import HTTPConnection, HTTPSConnection
from urllib3.connectionpool import HTTPConnectionPool, HTTPSConnectionPool

MAX_REDIRECTS = 5
# Above every caller's own read cap (podroll 2 MB, enrich and the boostbot's
# feed 8 MB, the duration probe 64 KB windows), so it changes no real fetch:
# it bounds the one fetch that had no cap (a Fountain page, ~90 KB measured
# 2026-12-10) and any future caller that forgets one.
MAX_BYTES = 16 * 1024 * 1024
DEADLINE = 120              # seconds, a whole call including the body
TIMEOUT = (10, 30)          # (connect, read) when the caller names none

_SCHEMES = {"http", "https"}

# Not "global" by IANA, or reachable as such through a translation prefix.
_CGNAT = ipaddress.ip_network("100.64.0.0/10")
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_NAT64_LOCAL = ipaddress.ip_network("64:ff9b:1::/48")
_6TO4 = ipaddress.ip_network("2002::/16")


class UnsafeURL(requests.RequestException):
    """The URL's scheme or one of its host's addresses is not fetchable."""


class TooLarge(requests.RequestException):
    """The body ran past max_bytes."""


class DeadlineExceeded(requests.RequestException):
    """The call ran past its wall-clock deadline."""


class _Blocked(ValueError):
    """Raised inside urllib3, which retries OSErrors; Session turns it into
    UnsafeURL. A ValueError passes through the pool untouched."""


def blocked(ip):
    """True when `ip` (str or ip_address) is anything but a public unicast
    address, including a public-looking v6 that embeds a v4 which is not."""
    ip = ipaddress.ip_address(ip) if isinstance(ip, str) else ip
    if ip.version == 6:
        if ip.ipv4_mapped is not None:
            return blocked(ip.ipv4_mapped)
        if ip in _NAT64:
            return blocked(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
        if ip in _NAT64_LOCAL:
            return True
        if ip in _6TO4:
            return blocked(ip.sixtofour)
        if ip.teredo is not None:
            return True
    if ip.version == 4 and ip in _CGNAT:
        return True
    return (not ip.is_global or ip.is_multicast or ip.is_private
            or ip.is_loopback or ip.is_link_local or ip.is_reserved
            or ip.is_unspecified)


def vetted_addresses(host, port):
    """Every address `host` resolves to, in resolver order, if ALL are public.
    Raises _Blocked naming the first that is not."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise                               # urllib3 reports it as a name error
    out = []
    for family, _t, _p, _c, sa in infos:
        addr = sa[0].split("%", 1)[0]       # drop a v6 zone id
        if blocked(addr):
            raise _Blocked(f"{host} resolves to a non-public address ({addr})")
        if addr not in out:
            out.append(addr)
    if not out:
        raise _Blocked(f"{host} resolves to nothing")
    return out


class _PinnedMixin:
    """Connect to a vetted address, not to the name: `_dns_host` is what
    urllib3 hands the socket, `host` (left alone) is what TLS and Host use."""

    def _new_conn(self):
        name = self._dns_host
        last = None
        try:
            for addr in vetted_addresses(name, self.port):
                self._dns_host = addr
                try:
                    # Kept for the deadline watchdog: http.client drops
                    # `self.sock` once a close-delimited body is handed over.
                    self.pinned_sock = super()._new_conn()
                    return self.pinned_sock
                except Exception as e:        # next address, as create_connection would
                    last = e
        finally:
            self._dns_host = name
        raise last


class _SafeHTTPConnection(_PinnedMixin, HTTPConnection):
    pass


class _SafeHTTPSConnection(_PinnedMixin, HTTPSConnection):
    pass


class _SafeHTTPPool(HTTPConnectionPool):
    ConnectionCls = _SafeHTTPConnection


class _SafeHTTPSPool(HTTPSConnectionPool):
    ConnectionCls = _SafeHTTPSConnection


class _SafeAdapter(HTTPAdapter):
    def init_poolmanager(self, *args, **kwargs):
        super().init_poolmanager(*args, **kwargs)
        self.poolmanager.pool_classes_by_scheme = {"http": _SafeHTTPPool,
                                                   "https": _SafeHTTPSPool}

    def proxy_manager_for(self, *args, **kwargs):
        raise UnsafeURL("proxies are not used for third-party URLs")


def check_url(url):
    """Refuse a URL whose scheme is not http(s) or which names no host.
    The address check happens at connect time (see the module docstring)."""
    parts = urlsplit(url or "")
    if parts.scheme.lower() not in _SCHEMES:
        raise UnsafeURL(f"scheme not allowed: {parts.scheme or '(none)'}")
    if not parts.hostname:
        raise UnsafeURL("no host in URL")


def _guard(resp, max_bytes, deadline):
    """Wrap resp.iter_content so every read counts against the caps.

    A read blocks until its whole chunk arrives, so checking the clock between
    chunks lets a server trickling a byte a second hold the call far past its
    deadline. A watchdog shuts the socket at the deadline instead, which wakes
    the blocked read; it is cancelled when the body ends or the response is
    closed, before the connection can go back to the pool."""
    inner, close = resp.iter_content, resp.close
    state = {"done": False}

    def kill():
        if state["done"]:
            return
        sock = getattr(getattr(resp.raw, "connection", None), "pinned_sock", None)
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    timer = threading.Timer(max(0.0, deadline - time.monotonic()), kill)
    timer.daemon = True
    timer.start()

    def finish():
        state["done"] = True
        timer.cancel()

    def guarded_close():
        finish()
        close()

    def iter_content(chunk_size=1, decode_unicode=False):
        n = 0
        try:
            for chunk in inner(chunk_size=chunk_size, decode_unicode=decode_unicode):
                if time.monotonic() > deadline:
                    raise DeadlineExceeded(f"deadline passed reading {resp.url}")
                n += len(chunk.encode("utf-8") if isinstance(chunk, str) else chunk)
                if n > max_bytes:
                    raise TooLarge(f"body exceeds {max_bytes} bytes: {resp.url}")
                yield chunk
        except (DeadlineExceeded, TooLarge):
            guarded_close()
            raise
        except Exception as e:
            if time.monotonic() >= deadline:
                guarded_close()
                raise DeadlineExceeded(f"deadline passed reading {resp.url}") from e
            raise
        finally:
            finish()

    resp.iter_content, resp.close = iter_content, guarded_close
    return resp


class Session(requests.Session):
    """requests.Session for third-party URLs. Extra keyword arguments on any
    request: `max_bytes` and `deadline` (seconds), defaults above."""

    def __init__(self, max_bytes=MAX_BYTES, deadline=DEADLINE):
        super().__init__()
        self.trust_env = False                # no proxies, no .netrc
        self.max_redirects = MAX_REDIRECTS
        self.max_bytes, self.deadline = max_bytes, deadline
        self.adapters.clear()
        self.mount("https://", _SafeAdapter())
        self.mount("http://", _SafeAdapter())

    def request(self, method, url, *args, max_bytes=None, deadline=None, **kwargs):
        check_url(url)
        if kwargs.get("timeout") is None:
            kwargs["timeout"] = TIMEOUT
        kwargs.pop("proxies", None)
        stream = kwargs.pop("stream", False)
        limit = self.max_bytes if max_bytes is None else max_bytes
        until = time.monotonic() + (self.deadline if deadline is None else deadline)
        resp = super().request(method, url, *args, stream=True, **kwargs)
        if time.monotonic() > until:
            resp.close()
            raise DeadlineExceeded(f"deadline passed before the body of {url}")
        _guard(resp, limit, until)
        if not stream:
            try:
                resp._content = b"".join(resp.iter_content(65536))
            finally:
                resp.close()
        return resp

    def send(self, request, **kwargs):
        # Each redirect hop comes back through here: refuse a non-http(s) one
        # before an adapter is looked up.
        check_url(request.url)
        try:
            return super().send(request, **kwargs)
        except _Blocked as e:
            raise UnsafeURL(str(e)) from e


def request(method, url, **kwargs):
    """One-off request, as requests.request: a streamed response stays
    readable after the session closes, as it does there."""
    with Session() as s:
        return s.request(method, url, **kwargs)


def get(url, **kwargs):
    return request("GET", url, **kwargs)


def head(url, **kwargs):
    kwargs.setdefault("allow_redirects", False)
    return request("HEAD", url, **kwargs)


# ── relays ────────────────────────────────────────────────────────────────────
# A relay URL is as much a stranger's address as a feed URL: the collector
# reads every booster's kind 10002 and connects to what it names.
# relays.reachable_from_here drops a literal private IP or a local name, but a
# public name that resolves to 192.168.1.2 passed (2026-12-10). So the relay
# socket is opened here, to a vetted address, and websocket-client is handed
# it (`create_connection(url, socket=...)` skips its own lookup and, for wss,
# its own TLS: the wrap below does that, verifying the certificate against
# the name).
_RELAY_SCHEMES = {"ws": 80, "wss": 443}


def relay_socket(url, timeout):
    """A connected socket for relay `url`, TLS-wrapped for wss, to an address
    `vetted_addresses` passed. Raises UnsafeURL for a scheme or an address it
    refuses, and the socket's own error (TimeoutError, OSError) for one it
    could not reach."""
    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    if scheme not in _RELAY_SCHEMES or not parts.hostname:
        raise UnsafeURL(f"not a relay URL: {url[:80]}")
    host, port = parts.hostname, parts.port or _RELAY_SCHEMES[scheme]
    try:
        addrs = vetted_addresses(host, port)
    except _Blocked as e:
        raise UnsafeURL(str(e)) from None
    last = None
    for addr in addrs:
        try:
            sock = socket.create_connection((addr, port), timeout=timeout)
        except OSError as e:
            last = e
            continue
        if scheme == "wss":
            try:
                sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
            except Exception:
                sock.close()
                raise
        return sock
    raise last

