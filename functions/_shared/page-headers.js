/**
 * The headers every HTML page carries, for the pages a Function renders.
 *
 * ⚠️ PAGES' `_headers` FILE DOES NOT REACH A FUNCTION'S RESPONSE (Cloudflare's
 * own docs: "not currently applied to responses from Functions, even if the
 * Function route matches"). Until 2026-12-10 the homepage, the chart pages,
 * search, discover, the four detail pages, the year charts and the #40HPW
 * boards went out with no anti-framing header at all, while /about had them;
 * found in the Coordinator's review after the Primal worm. A page that can be
 * framed can have its Boost and Pay buttons clicked through a decoy.
 *
 * So every Function that answers text/html spreads these first, and
 * test-head-routes holds that to every `text/html` in functions/. `_headers`
 * keeps the same four for the static pages; change them together.
 *
 * The CSP here is the header half only (`frame-ancestors`, which a meta tag
 * cannot carry). The script policy is still each page's meta tag; the two
 * are enforced together, each narrowing the other.
 */
export const PAGE_HEADERS = Object.freeze({
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
});

/** An asset-server response passed through as it came (a shell that failed
 *  to load answers with the asset server's own error page), wearing the four.
 *  `return shell` alone left that page frameable (the predeploy check). */
export function withPageHeaders(response) {
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(PAGE_HEADERS)) out.headers.set(k, v);
  return out;
}
