// The four detail pages' 404 (/show, /episode, /artist, /booster), in the
// site's own chrome.
//
// Each page used to answer a miss with a page of its own built inline: no nav,
// no footer, no theme boot, so it was always light and its only way out was
// the browser's back button. An app opened from the home screen has no back
// button, which made it a dead end (Adam's test, 2026-12-09, on /booster).
// Now each answers with 404.html, the static page every other miss gets, with
// the page's own heading, line and explanation put in place of the generic
// ones. charts-page.js#notFoundPage serves the same file unchanged.
//
// ⚠️ THE THREE REPLACEMENTS ARE AGAINST MARKUP 404.html SHIPS: the <title>,
// the page-header's <h1> and the paragraph after it, and the soon-card
// section. A shell edited out from under one of them still serves (the
// generic wording stands in that spot); a shell that cannot be fetched at all
// gets the plain inline page below, which is what these misses served before.
//
// `title` is plain text; `line` and `card` are HTML the caller has already
// escaped. Function replacements throughout, so a `$` in a guid is not read
// as a replacement pattern.
import { assetGet } from "./head.js";
import { htmlEscape } from "../../assets/js/nostr-text.js";
import { PAGE_HEADERS } from "./page-headers.js";

// `status` and `cache` are for the one miss that is not a miss: Podcast Index
// did not answer, so the page is unknown rather than absent (2026-12-11). That
// answer is a 503 and is never cached, so the next reader asks again.
export async function detailNotFound(context, { title, line, card, status = 404, cache = "public, max-age=120" }) {
  const { request, env } = context;
  const headers = { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache };
  let shell = null;
  try {
    const r = await env.ASSETS.fetch(assetGet(request, "/404"));
    if (r.ok) shell = await r.text();
  } catch { /* the plain page below */ }

  if (shell) {
    const html = shell
      .replace(/<title>[^<]*<\/title>/, () => `<title>${htmlEscape(title)} — OnlyBoosts</title>`)
      .replace(/(<span class="page-eyebrow">)404(<\/span>)/, (_, o, c) => `${o}${status}${c}`)
      .replace(/<h1>[^<]*<\/h1>(\s*)<p>[\s\S]*?<\/p>/, (_, gap) => `<h1>${htmlEscape(title)}</h1>${gap}<p>${line}</p>`)
      .replace(/<section class="soon-card">[\s\S]*?<\/section>/, () => `<section class="soon-card">\n      ${card}\n    </section>`);
    return new Response(html, { status, headers });
  }

  return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex" />
  <!-- Shared CSP, here too since 2026-12-16 (Chad's security review, L2): this
       fallback is served when the /404 shell cannot be fetched. -->
  <meta http-equiv="Content-Security-Policy" content="
    default-src 'self';
    script-src 'self' 'sha256-0N+ktSxMf5YL0mcjPDWNYAZM5Z66bJSQsmSfYEjcgVs=' 'sha256-29YR7Ci1Vl9DYcpuiU8/teUvvkrKWzsTeGHAGSWMPXc=' 'sha256-JK0vRd1SPXjCMxgasUq0gSIEWjDD4MdYOz3tJ88uCFQ=' 'sha256-Q+rIPr7va4/cNYOVM5sqH6uH+jY9upPS2Txgn35WLJA=' 'sha256-jLpPx4uxwRWERu5QpUY5T0y8S2xAs7oBZSugfu1PQjo=' 'sha256-xl5E3xMk154vWl/wNJ2Qg+j7NUv/7eRuEbq/3fiiV3U=' 'wasm-unsafe-eval' https://static.cloudflareinsights.com/beacon.min.js https://static.cloudflareinsights.com/beacon.min.js/;
    style-src 'self' 'unsafe-inline';
    img-src 'self' data: https:;
    font-src 'self' data:;
    connect-src 'self' https: wss:;
    media-src 'self' https: blob:;
    base-uri 'self';
    form-action 'self';
    object-src 'none';
  " />
  <title>${htmlEscape(title)} — OnlyBoosts</title>
  <link rel="icon" type="image/png" href="/assets/onlyboosts_favicon.png?v=d5" />
  <link rel="stylesheet" href="/assets/css/nav.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/footer.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/theme.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/page.css?v=ob-v553" />
</head>
<body>
<section class="page-header">
  <p class="page-eyebrow">${status}</p>
  <h1>${htmlEscape(title)}</h1>
  <p>${line}</p>
</section>
<main class="page-main">
  <div class="page-inner">
    <div class="soon-card">
      ${card}
      <p><a href="/">OnlyBoosts home →</a></p>
    </div>
  </div>
</main>
<script src="/assets/js/sw-register.js?v=ob-v553" defer></script>
</body>
</html>`, { status, headers });
}
