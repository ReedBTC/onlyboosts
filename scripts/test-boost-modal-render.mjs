#!/usr/bin/env node
/**
 * The boost modal's component body, checked for bindings read before they are
 * declared.
 *
 * ⚠️ IT EXISTS BECAUSE ONE OF THESE REACHED PRODUCTION AND WAS INVISIBLE UNTIL
 * A REAL PAYMENT WAS IN FLIGHT. `paySeconds` read `payTick` about thirty lines
 * above its `useState`, which is a temporal dead zone — but the read sits
 * inside a ternary, `payingLeg?.startedAt ? (… payTick …) : 0`, so the branch
 * is only evaluated once a leg is actually paying. The form rendered, the done
 * screen rendered, every test passed, and then a live boost threw
 * `Cannot access 'payTick' before initialization` **during render**, about a
 * second in.
 *
 * What that costs is out of proportion to the typo, which is why this is worth
 * a script of its own. A render error with no boundary above it **unmounts the
 * React root**: the modal vanishes mid-payment, the payment completes anyway
 * because its promise is detached, no note is ever published because `phase`
 * never reaches 'done', and the page's Boost button is dead until a reload
 * because the host root no longer exists. Four unrelated-looking symptoms, one
 * missing line-order.
 *
 * ⚠️ THIS REPO HAS NO LINTER. `no-use-before-define` would catch this class in
 * one rule, and adding eslint to `login-widget/` is the better fix if anyone
 * ever wants it. Until then this scan is the whole defence, so **keep it
 * pointed at every component that renders during a payment**.
 *
 * ⚠️ IT IS A TEXT SCAN, NOT AN EXECUTION. A real render test would need jsdom
 * (state has to advance past 'form' before the crashing branch is reachable,
 * and `renderToString` runs no effects), which is a dependency this repo does
 * not have. The scan cannot see everything a renderer would; what it does see
 * is the exact failure that got us here, cheaply, with no new dependency.
 *
 * Run: node scripts/test-boost-modal-render.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

// Every component that renders while a leg is in flight. A crash in any of
// these takes the widget root down mid-payment.
const TARGETS = [
  ['login-widget/src/components/ExternalBoostModal.jsx', 'export default function ExternalBoostModal'],
  // Not in flight, but mounted inside the same root with a typed message and
  // an amount behind it: a crash here loses the form.
  ['login-widget/src/components/GifPicker.jsx', 'export default function GifPicker'],
  // Not in flight either, but it saves a key and publishes a profile from a
  // press: a crash between the two leaves the account half made on screen.
  ['login-widget/src/components/OnboardingModal.jsx', 'export default function OnboardingModal'],
]

let passed = 0
function ok(label) { passed++; console.log(`  ✓ ${label}`) }

/**
 * Top-level `const`/`let` bindings of one function body, in source order.
 * Anchored to two-space indentation, which is the component body's own level:
 * a binding nested inside a callback or a block has its own scope and cannot
 * be the subject of this check.
 */
function topLevelBindings(body) {
  const decl = /^ {2}(?:const|let) (?:\[\s*([A-Za-z0-9_]+)\s*,\s*[A-Za-z0-9_$]+\s*\]|([A-Za-z0-9_]+))\s*=/gm
  const out = []
  let m
  while ((m = decl.exec(body))) out.push({ name: m[1] || m[2], at: m.index })
  return out
}

/** Reads of `name` in `text`, ignoring comment lines and property accesses. */
function readsOf(name, text) {
  const re = new RegExp(`(?<![A-Za-z0-9_.$])${name}(?![A-Za-z0-9_])`, 'g')
  return [...text.matchAll(re)].filter((hit) => {
    const lineStart = text.lastIndexOf('\n', hit.index) + 1
    const lineEnd = text.indexOf('\n', hit.index)
    const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
    // JSDoc and `//` lines name these bindings constantly and mean nothing by
    // it. This is the one heuristic in here; a binding named only in prose
    // above its declaration is not a use.
    return !/^\s*(\*|\/\/|\/\*)/.test(line)
  })
}

console.log('\nNo binding is read before it is declared:')
for (const [file, anchor] of TARGETS) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  const start = src.indexOf(anchor)
  assert.notEqual(start, -1, `${file}: could not find "${anchor}" — was the component renamed?`)
  const body = src.slice(start)

  const offenders = []
  for (const { name, at } of topLevelBindings(body)) {
    const hits = readsOf(name, body.slice(0, at))
    if (hits.length) {
      const line = body.slice(0, hits[0].index).split('\n').length
      const declLine = body.slice(0, at).split('\n').length
      offenders.push(`${name} — read at body line ${line}, declared at ${declLine}`)
    }
  }
  assert.deepEqual(offenders, [], `${file}: temporal dead zone(s)\n  ${offenders.join('\n  ')}`)
  ok(`${file.split('/').pop()} (${topLevelBindings(body).length} bindings checked)`)
}

// ⚠️ THE SCAN IS ONLY WORTH ANYTHING IF IT STILL DETECTS THE ORIGINAL BUG.
// A regex that quietly stops matching passes forever, which is the failure
// mode of every text-based check. So it is fed the shape it was written for.
console.log('\nThe scan still catches the bug it was written for:')
const REGRESSION = `export default function Thing() {
  const legs = []
  const paying = legs[0]
  const seconds = paying?.startedAt
    ? Math.floor(((payTick || Date.now()) - paying.startedAt) / 1000)
    : 0
  const [payTick, setPayTick] = useState(0)
  return seconds
}`
{
  const body = REGRESSION.slice(REGRESSION.indexOf('export default function Thing'))
  const caught = topLevelBindings(body)
    .filter(({ name, at }) => readsOf(name, body.slice(0, at)).length)
    .map((b) => b.name)
  assert.deepEqual(caught, ['payTick'], 'the scan no longer detects the shipped bug')
  ok('the payTick shape is still detected')
}
{
  // And the other direction: a binding merely NAMED in a comment above its
  // declaration is not a use, or every documented constant would fail.
  const body = `export default function Thing() {
  // \`later\` is explained here, above where it lives.
  const first = 1
  const later = 2
  return first + later
}`.slice(0)
  const caught = topLevelBindings(body)
    .filter(({ name, at }) => readsOf(name, body.slice(0, at)).length)
  assert.deepEqual(caught, [], 'a comment mentioning a binding must not count as a read')
  ok('a binding named in a comment above itself is not a use')
}

// ─── The theme actually reaches the page ───────────────────────────────────
/**
 * ⚠️ A TAILWIND ARBITRARY VALUE THAT TAILWIND CANNOT CLASSIFY EMITS THE WRONG
 * PROPERTY, SILENTLY, AND THE BUILD SAYS NOTHING. Caught while shipping the
 * light theme: `font-[var(--font-display)]` compiled to
 * `font-weight: var(--font-display)` — Tailwind cannot tell a family from a
 * weight in a bare `font-[…]`, guessed weight, and produced a declaration the
 * browser then ignored. Every heading was in the default sans and every class
 * name in the markup looked correct. `font-[family-name:var(--font-display)]`
 * is the fix, and the same trap sits on `ring-`, `text-` and `bg-` wherever a
 * value could be read as a length or a colour.
 *
 * So the check is on the OUTPUT, not the source: for each token the modals
 * depend on, assert the built bundle carries a rule that actually sets it.
 * The CSS is injected as a JS string, so its selector escapes are doubled;
 * matching on the declaration side avoids that entirely.
 */
console.log('\nThe themed classes emit real CSS:')
{
  const bundle = readFileSync(new URL('../assets/widgets/login-widget.js', import.meta.url), 'utf8')
  // [css property, token] — the pair that has to appear together in the built
  // CSS. Kept as pairs rather than as one string because `--tw-ring-color` has
  // a space after its colon and the minifier trims `0.55` to `.55`, so any
  // exact-string form passes today and rots on the next build.
  const REQUIRED = [
    ['background-color', '--modal-bg'],
    ['background-color', '--modal-field'],
    ['background-color', '--modal-inset'],
    ['background-color', '--brand'],
    ['background-color', '--brand-tint'],
    ['background-color', '--scrim'],
    ['color', '--ink'],
    ['color', '--muted'],
    ['color', '--ok'],
    ['color', '--warn'],
    ['color', '--danger'],
    ['border-color', '--border'],
    ['accent-color', '--brand'],
    // The two that compiled wrong once. Family, not weight; ring COLOUR, not width.
    ['font-family', '--font-display'],
    ['--tw-ring-color', '--brand-ring'],
  ]
  const missing = REQUIRED.filter(([prop, token]) =>
    !new RegExp(`${prop}:\\s*var\\(${token}[,)]`).test(bundle))
  assert.deepEqual(missing.map(([p, t]) => `${p}:var(${t})`), [],
    'the built widget emits no rule for the above')
  ok(`${REQUIRED.length} declarations present in the built bundle`)

  // And the wrong-property version must not come back.
  assert.equal(bundle.includes('font-weight:var(--font-display)'), false,
    'font-[var(--font-display)] is compiling to font-weight again — it needs the family-name hint')
  ok('no token is being applied as the wrong property')

  /**
   * ⚠️ THE SECOND SILENT-FAILURE SHAPE, FOUND THE SAME WAY: Tailwind cannot
   * apply an opacity modifier to an arbitrary `var()` colour. `border-[var(--
   * brand)]/40` emits **nothing at all** — not a wrong property this time, just
   * no rule — so the element falls back to `currentColor` and the build says
   * nothing. Five of these had crept in across the modals.
   *
   * There is no way to express it in the token, so the rule is: an alpha on a
   * var is a literal `rgba()` or a different token. This scan is what enforces
   * it, since neither Tailwind nor the bundler will.
   */
  const ALPHA_ON_VAR = /(?:bg|text|border|ring|divide|from|to|via)-\[var\(--[a-z-]+\)\]\/\d/
  /* ⚠️ EVERY COMPONENT, READ OFF THE DIRECTORY, NOT A LIST. This was fourteen
   * hardcoded names until 2026-08-23, and a hardcoded list has exactly one
   * failure mode: a new component is added, nobody remembers this file, and it
   * is silently uncovered by both of the scans below — which are the whole
   * defence against two failures that are invisible in the build and in the
   * markup. It also went stale in the other direction the moment the LB modals
   * were deleted, taking the test down with it. A component carrying no
   * Tailwind classes simply yields no matches, so the glob costs nothing. */
  const styled = readdirSync(new URL('../login-widget/src/components/', import.meta.url))
    .filter((f) => f.endsWith('.jsx'))
    .map((f) => f.replace(/\.jsx$/, ''))
    .sort()
  const offenders = []
  for (const name of styled) {
    const text = readFileSync(new URL(`../login-widget/src/components/${name}.jsx`, import.meta.url), 'utf8')
    for (const line of text.split('\n')) {
      const hit = line.match(ALPHA_ON_VAR)
      if (hit) offenders.push(`${name}: ${hit[0]}`)
    }
  }
  assert.deepEqual(offenders, [], `an opacity modifier on a var() colour emits no CSS:\n  ${offenders.join('\n  ')}`)
  ok('no class applies an alpha to a var() colour')

  /**
   * ⚠️ EVERY `var()` IN THE WIDGET CARRIES A LITERAL FALLBACK, AND AN INVISIBLE
   * MODAL IS WHY.
   *
   * The widget's colours live in `assets/css/theme.css`, a file it does not
   * control and cannot version together with itself. `scripts/stamp-assets.js`
   * gives every asset URL a `?v=` so one version of one file can never meet
   * another — except that **`assets/widgets/` files are stamped at the
   * reference site and never rewritten**, so `login-widget.js?v=ob-v94` and
   * `?v=ob-v95` are the same file on disk and the server hands back the current
   * build for either. A browser holding `theme.css?v=ob-v94` in its four-hour
   * HTTP cache while fetching the widget fresh therefore gets **a new widget
   * against an old stylesheet**, which is precisely the `ob-v53` class of
   * failure the stamper exists to prevent, arriving through the one door it
   * cannot close.
   *
   * An undefined custom property makes the whole declaration invalid at
   * computed-value time, so `background-color: var(--modal-bg)` resolves to
   * **transparent**. Observed 2026-08-21: the boost modal rendered as a
   * near-invisible outline over the dimmed page, mid-payment-flow.
   *
   * The fallbacks are mirrors, not a second source of truth: this assertion
   * reads `theme.css` and requires each one to equal the token's current value,
   * so editing the palette without re-running the mirror fails here.
   */
  const themeCss = readFileSync(new URL('../assets/css/theme.css', import.meta.url), 'utf8')
  const rootBlock = themeCss.slice(themeCss.indexOf('\n:root {'))
  const declared = {}
  for (const m of rootBlock.slice(0, rootBlock.indexOf('\n}')).matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) {
    declared[m[1]] = m[2].replace(/\s+/g, '')
  }
  // ⚠️ THE FONT TOKENS MIRROR TOO, VIA THE UNDERSCORE. Tailwind converts `_` to
  // a space inside an arbitrary value, so `'Playfair_Display'` compiles to the
  // real family — which matters, because the earlier `Georgia,serif` fallback
  // meant a stale theme.css rendered every heading in a face this site uses
  // nowhere. Reported as "some weird font we dont use anywhere". Both sides are
  // stripped of `_` before comparing so the mirror still holds.
  const unspace = (v) => v.replace(/_/g, '')

  const bare = []
  const wrong = []
  for (const name of styled) {
    const text = readFileSync(new URL(`../login-widget/src/components/${name}.jsx`, import.meta.url), 'utf8')
    for (const m of text.matchAll(/var\((--[a-z0-9-]+)\)/g)) bare.push(`${name}: var(${m[1]})`)
    // ⚠️ A BALANCED WALK, NOT A REGEX. A fallback can be `rgba(0,175,240,0.32)`,
    // and `[^)]*` stops at the FIRST `)` — which reports every nested-paren
    // fallback as drifted while quoting a value identical to the one it is
    // compared against. That is a test failing on its own parser, which is the
    // most expensive kind of red.
    for (const m of text.matchAll(/var\((--[a-z0-9-]+),/g)) {
      const token = m[1]
      let i = m.index + m[0].length
      let depth = 1
      while (i < text.length && depth > 0) {
        if (text[i] === '(') depth++
        else if (text[i] === ')') { depth--; if (depth === 0) break }
        i++
      }
      const fallback = text.slice(m.index + m[0].length, i)
      if (declared[token] === undefined) { wrong.push(`${name}: ${token} is not in theme.css`); continue }
      if (unspace(declared[token]) !== unspace(fallback)) {
        wrong.push(`${name}: ${token} falls back to ${fallback}, theme.css says ${declared[token]}`)
      }
    }
  }
  assert.deepEqual(bare, [], `a var() with no fallback renders TRANSPARENT against a stale theme.css:\n  ${bare.join('\n  ')}`)
  ok('every var() in the widget carries a fallback')
  assert.deepEqual(wrong, [], `a fallback has drifted from theme.css:\n  ${wrong.join('\n  ')}`)
  ok('every fallback still equals its token in theme.css')

  /**
   * ⚠️ WITHOUT THIS, EVERY BORDER IN THE WIDGET DRAWS NOTHING. Tailwind's
   * `border` utility sets `border-width` only; the `border-style: solid` comes
   * from preflight, which is off here so the bundle cannot reset the host page.
   * `border-width: 1px` over CSS's initial `border-style: none` renders no
   * line, and `border-style` appeared nowhere in the built bundle at all.
   *
   * It survived the dark theme because those surfaces differ by fill. On the
   * light theme the borders carry all the definition, so their absence
   * flattened every modal into one pale rectangle — reported as "these colors
   * and lines all washout", which was right except that the lines were never
   * drawn. `login-widget/src/styles.css` restores it in a scoped base layer.
   */
  assert.equal(bundle.includes('border-style:solid'), true,
    'the base layer in styles.css is gone — every border in the widget is invisible')
  ok('borders have a style, so they actually draw')

  /**
   * ⚠️ THE RESET IS SCOPED TO `.lb-w` AND EVERY PORTAL MUST WEAR IT. A portal
   * renders into `document.body`, outside any wrapper, so a `createPortal` that
   * forgets the wrapper puts a modal back in the browser's native form chrome —
   * the "weird button outlines" of 2026-08-21, which were the operating
   * system's own. That reads as a styling bug rather than a missing div, so it
   * is checked here instead of being left to be noticed.
   */
  assert.equal(/:where\(\.lb-w\)/.test(bundle), true,
    'the scoped preflight is gone — every button reverts to native OS chrome')
  ok('the scoped reset is in the bundle')

  /**
   * ⚠️ AND EVERY PORTAL STILL HAS TO BE PASSED A CONTAINER. Adding the wrapper
   * by hand put the closing `</div>` on the wrong side of the comma in **eight
   * of ten** call sites, so `createPortal(<div>…document.body</div>)` received
   * ONE argument and rendered nothing. It is valid JSX — `document.body` simply
   * became text inside the div — so the build was silent, every test passed,
   * and the only symptom was that the Boost button and the nav Log in button
   * stopped opening anything at all.
   *
   * So this walks to the matching paren and counts top-level commas rather than
   * pattern-matching the source, because the broken form and the correct form
   * differ by six characters in the middle of a JSX block.
   */
  const portalFiles = ['index.jsx', 'components/IdentityDropdown.jsx', 'components/ToastHost.jsx', 'components/BoostProgressBanner.jsx']
  const unwrapped = []
  const argless = []
  for (const file of portalFiles) {
    const text = readFileSync(new URL(`../login-widget/src/${file}`, import.meta.url), 'utf8')
    for (const m of text.matchAll(/createPortal\(/g)) {
      let i = m.index + m[0].length
      let depth = 1
      let commas = 0
      while (i < text.length && depth > 0) {
        const c = text[i]
        if ('([{'.includes(c)) depth++
        else if (')]}'.includes(c)) { depth--; if (!depth) break }
        else if (c === ',' && depth === 1) commas++
        i++
      }
      const call = text.slice(m.index, i)
      const line = text.slice(0, m.index).split('\n').length
      if (!call.includes('lb-w')) unwrapped.push(`${file}:${line}`)
      if (commas < 1 || /document\.body<\//.test(call)) argless.push(`${file}:${line}`)
    }
  }
  assert.deepEqual(argless, [], `createPortal called with no container — it renders NOTHING:\n  ${argless.join('\n  ')}`)
  ok('every createPortal is passed a container')
  assert.deepEqual(unwrapped, [], `a portal renders outside the .lb-w scope:\n  ${unwrapped.join('\n  ')}`)
  ok('every createPortal wraps its children in the scope')

  // ⚠️ `:where()` is what keeps the reset at preflight's own specificity. Drop
  // it and `.lb-w button { padding: 0 }` outranks `.py-3`, flattening every
  // button in the widget — a far worse outcome than the bug it was fixing.
  const css = readFileSync(new URL('../login-widget/src/styles.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')   // the prose names `.lb-w` constantly
  const naked = [...css.matchAll(/(?<!:where\()\.lb-w\b/g)].length
  assert.equal(naked, 0,
    `${naked} selector(s) use .lb-w without :where() — the reset now outranks the padding utilities`)
  ok('the reset stays at preflight specificity')

  /* ⚠️ AND THE `.lb-w` CHECK ABOVE IS NOT ENOUGH, BECAUSE AN ATTRIBUTE
   * SELECTOR CARRIES CLASS WEIGHT.
   *
   * `:where(.lb-w) [type='button']` passes that check — the scope IS wrapped —
   * and is still (0,1,0), dead level with `.bg-[var(--brand-dd,#0a6fa8)]`.
   * This file is appended AFTER `@tailwind utilities`, so the tie broke in the
   * reset's favour and `background-color: transparent` won. Every element in
   * the widget carrying an explicit `type="button"` had its `bg-*` utility
   * silently killed, from the day the reset shipped until 2026-08-22. It
   * surfaced as four boost presets rendering at the modal's own background
   * with the picked one white-on-white, and it was reported as a colour bug
   * twice before anyone measured the pixels.
   *
   * So this computes the real specificity of every selector in the scoped
   * reset and demands (0,0,0). `:where()` contributes nothing, which is what
   * makes that reachable. */
  const specificity = (sel) => {
    // :where(...) contributes zero, so remove it and its contents, innermost
    // first, before counting anything.
    let s = sel
    for (let guard = 0; guard < 20; guard++) {
      const next = s.replace(/:where\(([^()]*)\)/g, '')
      if (next === s) break
      s = next
    }
    return {
      a: (s.match(/#[\w-]+/g) || []).length,
      b: (s.match(/\.[\w-]+/g) || []).length + (s.match(/\[/g) || []).length,
    }
  }
  const overweight = []
  for (const [, selector] of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    if (!selector.includes('.lb-w')) continue
    // Strip :where() first: its contents may hold the commas that would
    // otherwise split one selector into several.
    let flat = selector
    for (let guard = 0; guard < 20; guard++) {
      const next = flat.replace(/:where\(([^()]*)\)/g, ':where()')
      if (next === flat) break
      flat = next
    }
    for (const part of flat.split(',')) {
      const { a, b } = specificity(part)
      if (a || b) overweight.push(`(0,${b},…) ${part.trim()}`)
    }
  }
  assert.deepEqual(overweight, [], 
    `the scoped reset outranks a Tailwind utility and will silently beat it:\n  ${overweight.join('\n  ')}`)
  ok('no reset selector can outrank a utility class')

  // ⚠️ The bundle is a build artifact. If it is stale the two assertions above
  // pass against yesterday's CSS, so the source is checked to agree with it.
  const src = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.equal(/\bbg-neutral-|\btext-neutral-|\bbg-orange-|\btext-amber-400\b/.test(src), false,
    'ExternalBoostModal still carries dark-theme classes — was the widget rebuilt?')
  ok('the boost modal carries no dark-theme classes')
}

// ─── The nav's Donate button points at the flow that has no login gate ──────
//
// ⚠️ THIS SHIPPED WIRED THE WRONG WAY AND LOOKED FINE. `nav-widget-boot.js`'s
// click handler was pointed at `openSiteDonation`, but React mounts `BoostApp`
// over `#lb-boost-slot` the moment the bundle lands, so that handler governs
// only the press before the widget exists. `BoostApp` still called
// `openShowBoost`, whose first gate is a bare `api.requestLogin()` — so Donate
// went on demanding a Nostr account, while every file anyone would grep said it
// did not. Nothing errored, and the boot script's fallback branch made the
// wiring read as deliberate.
{
  const src = readFileSync(new URL('../login-widget/src/index.jsx', import.meta.url), 'utf8')
  const m = /function BoostApp\(\)\s*\{([\s\S]*?)\n\}/.exec(src)
  assert.notEqual(m, null, 'BoostApp not found — was it renamed?')
  assert.match(m[1], /api\.openSiteDonation\(\)/,
    'the nav Donate button must open the donation flow')
  assert.equal(/api\.openShowBoost\(/.test(m[1]), false,
    'BoostApp calls openShowBoost, whose Gate 1 is api.requestLogin() — Donate is login-gated again')
  ok('the nav Donate button opens the donation flow, not the login-gated tip')

  const boot = readFileSync(new URL('../assets/js/nav-widget-boot.js', import.meta.url), 'utf8')
  // The fallback is the part that hid it: degrading to openShowBoost turns a
  // stale bundle into a login wall rather than into a visible nothing.
  assert.equal(/LBLogin\?\.openShowBoost|LBLogin\.openShowBoost/.test(boot), false,
    'nav-widget-boot falls back to openShowBoost, which degrades into a login gate')
  ok('the boot script has no silent fallback to the login-gated flow')

  // Since 2026-11-26 Donate is /about#support's button and no page carries
  // #lb-boost-slot, so BoostApp never mounts and the boot script owns every
  // press. It must open the donation flow, and about.html must carry the hook.
  assert.match(boot, /document\.querySelector\('\[data-ob-donate\]'\)/,
    'the boot script no longer wires the /about Donate button')
  assert.match(boot, /window\.LBLogin\.openSiteDonation\(\)/,
    'the /about Donate button must open the donation flow')
  const about = readFileSync(new URL('../docs.html', import.meta.url), 'utf8')
  assert.match(about, /<section id="support">[\s\S]*?data-ob-donate[\s\S]*?<\/section>/,
    '/docs#support lost its Donate button')
  const nav = readFileSync(new URL('../partials/nav.html', import.meta.url), 'utf8')
  assert.equal(/id="lb-boost-slot"/.test(nav), false, 'Donate is back in the nav bar')
  assert.equal(/nav-about|>About</.test(nav), false, 'an About link is back in the nav (Reed, 2027-01-02: docs in the footer only)')
  ok('Donate lives on /docs#support, and the nav carries no About link')
}

// ─── One split, another wallet: the guards that keep it to one payment ──────
//
// 2026-11-11. A failed split can be handed to a second wallet as an invoice on
// screen. Every line pinned here is the difference between that and paying a
// recipient twice, and none of them changes how anything looks: with one
// removed the modal renders the same and the first sign is a donor's balance.
// A text scan for the reason the rest of this file is one; the money tests
// (test-payment-lookup, test-sign-boost) run the library halves for real.
{
  const src = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  const body = (name) => {
    const at = src.search(new RegExp(`\\n\\s*(?:async )?function ${name}\\(`))
    assert.notEqual(at, -1, `${name} not found — was it renamed?`)
    const open = src.indexOf('{', src.indexOf(')', at))
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
    }
    assert.fail(`${name} has no closing brace`)
  }

  assert.match(body('canRepayLeg'), /return leg\?\.status === STATUS\.FAILED && !leg\?\.qr\b/,
    'Retry must close for good once an invoice for the split is in another wallet')
  ok('Retry is FAILED-only, and never beside an invoice handed to another wallet')
  // The same day's second finding: a recipient whose own limits exclude the
  // amount answers a Retry with the same sentence in the same tick, so the
  // button did nothing anybody could see. It narrows the rule above.
  assert.match(body('canRepayLeg'), /return leg\?\.status === STATUS\.FAILED && !leg\?\.qr && !leg\?\.unpayable\n/,
    'a split the recipient cannot take at any attempt carries no Retry')
  ok('nor on a split the recipient\'s own limits rule out')

  const qr = body('handleQr')
  assert.match(qr, /const leg = legsRef\.current\[index\]/, 'the status is read where it is now, not at the last paint')
  assert.match(qr, /if \(leg\.status !== STATUS\.FAILED \|\| leg\.qr\) return/,
    'an invoice for an UNCERTAIN split is the double payment of 2026-08-19 with a QR code on it')
  assert.match(qr, /if \(recipient\.type !== 'lnaddress'\) return/)
  assert.match(qr, /if \(shareState === 'shared' \|\| shareState === 'signing'\) return/)
  assert.match(qr, /if \(repayingRef\.current\.has\(index\) \|\| qrLockRef\.current\.has\(index\)\) return/)
  ok('the other-wallet invoice is FAILED-only, lnaddress-only, and never beside a running Retry')

  const lockAt = qr.indexOf('qrLockRef.current.add(index)')
  const askAt = qr.indexOf('await requestLegInvoice(')
  assert.ok(lockAt !== -1 && askAt !== -1 && lockAt < askAt,
    'the lock is taken BEFORE the request: a Retry pressed while the invoice is being fetched would pay beside it')
  const release = [...qr.matchAll(/qrLockRef\.current\.delete\(index\)/g)]
  assert.equal(release.length, 1, 'the lock is released in one place')
  assert.ok(release[0].index > qr.indexOf('} catch (e) {'), 'and only when no invoice came back')
  assert.match(qr, /if \(!\/\^ln\[a-z0-9\]\+\$\/i\.test\(got\?\.invoice \|\| ''\)\) throw/,
    'what becomes a QR code and a lightning: link is held to an invoice\'s alphabet')
  ok('the lock is taken before the request and released only on failure')

  assert.match(body('handleRepay'),
    /if \(repayingRef\.current\.has\(index\) \|\| qrLockRef\.current\.has\(index\) \|\| legsRef\.current\[index\]\?\.qr\) return/)
  ok('a Retry refuses a split whose invoice is, or is about to be, in another wallet')

  const panel = body('QrPanel')
  assert.match(panel, /lookup: null,/, 'the connected wallet did not pay this invoice and must not be asked about it')
  assert.match(panel, /const watchable = !!qr\.paymentHash && \/\^https:\\\/\\\/\/i\.test\(qr\.verifyUrl \|\| ''\)/)
  ok('the payment is seen through the recipient\'s verify URL, and the connected wallet is never asked')

  // ⚠️ Reed's call, 2026-12-06: where the page cannot see the payment, the
  // booster's word counts ("an honor system here for self-reporting once
  // you've paid it is probably fine"). It reverses the 2026-11-11 rule.
  assert.match(panel, /\{!!onSelfReport && \(!watchable \|\| !watching\) && \(/,
    'offered where the provider gives no verify URL, and otherwise only once the watch has ended')
  assert.ok(panel.indexOf('if (locked) {') !== -1 && panel.indexOf('if (locked) {') < panel.indexOf('onClick={onSelfReport}'),
    'never once the note is going out: the panel has withdrawn the invoice by then')
  const self = body('handleSelfReport')
  assert.match(self, /const leg = legsRef\.current\[index\]/)
  assert.match(self, /if \(!leg \|\| leg\.status !== STATUS\.FAILED \|\| !leg\.qr\) return/,
    'only a FAILED split with an invoice in another wallet can be marked paid')
  assert.match(self, /if \(shareState === 'shared' \|\| shareState === 'signing'\) return/,
    'and not once the note\'s figure is fixed')
  assert.match(self, /updateLeg\(index, \{ status: STATUS\.PAID, viaQr: true, selfReported: true,/,
    'it moves what a settled verify URL moves, and stays viaQr: never evidence the connected wallet was alive')
  assert.equal(/requestLegInvoice|payLeg|sendPayment|handleRepay/.test(self), false, 'the press pays nothing')
  assert.match(src, /const allPaid = phase === 'done' && activeCount > 0 && paidCount === activeCount\n\s*&& !legs\.some\(\(l\) => l\?\.status === STATUS\.PAID && l\.selfReported\)/,
    'a boost holding a split the booster marked paid is "sent", never "delivered"')
  assert.match(src, /onSelfReport=\{phase === 'done' \? \(\) => handleSelfReport\(realIndex\) : null\}/)
  // The Coordinator's review: started false, a watchable panel painted the
  // button for a frame before its watch began.
  assert.match(panel, /const \[watching, setWatching\] = useState\(watchable && !locked\)/,
    'a watchable panel is watching from its first paint, so the button never flashes')
  assert.ok(panel.indexOf('const watchable =') < panel.indexOf('useState(watchable'), 'watchable is known before the state reads it')
  assert.match(src, /onQrSettled=\{\(\) => updateLeg\(realIndex, \{ status: STATUS\.PAID, viaQr: true, selfReported: false,/,
    'a split the verify URL saw is never left marked as the booster\'s word')
  ok('"I paid this invoice" marks a QR split paid on the booster\'s word, FAILED-only, before the note, paying nothing')

  assert.match(body('LegRow'), /const stuck = status === STATUS\.FAILED && !leg\?\.qr && !!retried && !locked && !checking/)
  assert.match(body('LegRow'), /const invoiceable = recipient\?\.type === 'lnaddress'\n/)
  assert.match(body('LegRow'), /const canQr = stuck && !!onQr && invoiceable && !leg\?\.noInvoice\n/,
    'a split that never got an invoice is refused the same way for a second wallet: no offer')
  ok('the offer follows a failed Retry, and a split that pays a node gets none')
  ok('nor does a split the recipient\'s side never issued an invoice for')

  // ⚠️ The button "didn't do anything" (Reed, 2026-11-11): the request failed
  // for the reason already printed on the row and wrote that sentence back
  // over itself. A failed request has its own field and its own line.
  const qrCatch = qr.slice(qr.indexOf('} catch (e) {'), qr.indexOf('} finally {'))
  assert.match(qrCatch, /updateLeg\(index, \{ qrError: /)
  assert.equal(/updateLeg\(index, \{[^}]*\berror:/.test(qrCatch), false,
    'a failed invoice request never overwrites the row\'s own reason')
  assert.match(body('LegRow'), /canQr && !qrBusy && !!leg\?\.qrError && \(/)
  ok('a failed invoice request is said on its own line, under the button')

  // The library half: where the split failed, and whether anything can change it.
  const lib = readFileSync(new URL('../login-widget/src/lib/externalBoost.js', import.meta.url), 'utf8')
  assert.match(lib, /: \{ status: STATUS\.FAILED, error: detail, noInvoice: true, unpayable: e\?\.unpayable \|\| null \}\)/,
    'the catch is the only place a split fails with no invoice issued, and it says so')
  assert.match(lib, /status: STATUS\.PENDING, error: null, paymentHash: null, verifyUrl: null,\n[\s\S]{0,400}?noInvoice: false, unpayable: null,/,
    'both describe one attempt; a Retry that gets its invoice sheds them')
  const fellBack = lib.indexOf('leg.keysendFellBack = true')
  const invoiceAfter = lib.indexOf('result = await payLnaddressLeg(leg, ctx, update, timer)', fellBack)
  const cleared = lib.indexOf('update({ paymentHash: null, verifyUrl: null })', fellBack)
  assert.ok(fellBack !== -1 && cleared !== -1 && invoiceAfter !== -1 && cleared < invoiceAfter,
    'the declined keysend\'s hash is off the leg before the invoice is asked for, or a refused invoice reads as unconfirmed and counts toward the note')
  ok('a split with no invoice is marked, per attempt, and a declined keysend leaves no hash behind')

  // ⚠️ A retried split told Helipad it was the whole boost until this date:
  // every later payment of one boost carries the first press's id and total.
  assert.equal((src.match(/boost: boostRef\.current,/g) || []).length, 3, 'the first pass, the Retry and the other-wallet invoice')
  assert.match(src, /boostRef\.current = \{ uuid: newBoostUuid\(\), totalSats: sats, totalWeight \}/)
  ok('the first pass, a Retry and the other-wallet invoice all carry one boost id and one total')
}

// The member's own preset amounts (Reed, 2026-12-12): an Edit beside
// "Amount (sats)" for a signed-in member, an editor that works on a phone,
// and a preset that still only fills the field. Round two the same day:
// little numbers, not big buttons, and up to twelve.
{
  const src = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.ok(!/\bPRESETS\b/.test(src.replace(/\/\/.*$/gm, '')), 'the fixed list is gone; the row reads the member\'s')
  assert.match(src, /const \[presets, setPresets\] = useState\(\(\) => loadBoostAmounts\(user\?\.pubkey, safeStorage\(\)\)\)/)
  assert.match(src, /\{presets\.map\(\(n\) => \{/)
  assert.match(src, /onClick=\{\(\) => \{ setAmount\(String\(n\)\); setError\(''\) \}\}/, 'a preset fills the field and does nothing else')
  assert.match(src, /\{signedIn && user\?\.pubkey && !editingPresets && \(/, 'Edit for a signed-in member only: the amounts are saved with the account')
  // Add one, remove one (Reed, 2026-12-12: no grid of boxes): the list with a × each, one field, an Add.
  assert.doesNotMatch(src, /grid-cols-\d+ sm:grid-cols-\d+ gap-1\.5"\>\s*\{Array\.from/, 'no grid of boxes')
  assert.match(src, /\{presetDraft\.map\(\(n\) => \(/)
  assert.match(src, /aria-label=\{`Remove \$\{n\.toLocaleString\(\)\}`\}\s*onClick=\{\(\) => \{ setPresetDraft\(removeBoostAmount\(presetDraft, n\)\)/)
  assert.match(src, /aria-label="Add an amount" placeholder="Add an amount"/)
  assert.match(src, /text-base sm:text-sm tabular-nums/, '16px on a phone, so iOS does not zoom')
  // Enter in the add field adds and does nothing else; the window still has no form.
  assert.ok(!/<form/.test(src), 'no form in the boost window')
  const keydowns = [...src.matchAll(/onKeyDown=\{\(e\) => \{([\s\S]*?)\n\s*\}\}/g)].map((m) => m[1])
  assert.equal(keydowns.length, 1, 'one key handler, on the add field')
  assert.match(keydowns[0], /if \(e\.key !== 'Enter'\) return\s*e\.preventDefault\(\)\s*const r = addBoostAmount\(presetDraft, presetNew\)/)
  assert.doesNotMatch(keydowns[0], /handlePay|startPay|setPhase|onSubmit/, 'Enter never reaches the boost')
  assert.match(src, /const amounts = cleanBoostAmounts\(presetDraft\)\s*\n\s*if \(!amounts\) \{ setPresetError\('Add at least one amount\.'\); return \}/, 'nothing is saved past an error')
  // Little numbers: a wrapping row of plain figures, the picked one filled --brand-dd with white.
  const row = src.slice(src.indexOf('{presets.map((n) => {'), src.indexOf('<input id="ob-boost-amount"'))
  assert.match(src, /<div className="flex flex-wrap items-center gap-x-1 gap-y-1 mb-2" role="group" aria-label="Amounts">\s*\{presets\.map/)
  assert.ok(!/flex-1|rounded-lg border|bg-\[var\(--brand-tint/.test(row), 'no big buttons in the row')
  assert.match(row, /\? 'bg-\[var\(--brand-dd,#0a6fa8\)\] text-white'/, 'the picked one is filled, never a faint tint')
  assert.match(src, /type="text" inputMode="numeric" pattern="\[0-9\]\*"/)
  assert.match(src, /window\.dispatchEvent\(new CustomEvent\(BOOST_AMOUNTS_EVENT/, 'the page is told, and carries them to the account')
  assert.match(src, /from '\.\.\/\.\.\/\.\.\/assets\/js\/boost-amounts\.js'/, 'one module for the rules, shared with the page')
  const at = (needle) => src.indexOf(needle)
  assert.ok(at('const [presets, setPresets]') < at('{presets.map(') && at('const [presetDraft, setPresetDraft]') < at('{presetDraft.map(') && at('const [presetNew, setPresetNew]') < at('value={presetNew}'), 'declared above the first read')
  const built = readFileSync(new URL('../assets/widgets/login-widget.js', import.meta.url), 'utf8')
  for (const s of ['Use the defaults', 'ob:boost-amounts-change', 'ob-boost-amounts:', 'Add an amount', 'is the max. Remove one to add another.']) assert.ok(built.includes(s), `built: ${s}`)
  ok('the presets are the member\'s, edited beside the amount, on a phone too')
}

console.log(`\n${passed} assertions passed.\n`)
