/* The 40 HPW boards, on the Members tab.
 *
 * Boost an episode and the board assumes you listened to all of it, then adds
 * up the durations. It is not a measurement of listening and the page says so.
 *
 * ⚠️ TWO BOARDS, AND THE SECOND ONE IS NOT A NICE-TO-HAVE. Hardly anybody
 * clears forty hours: re-measured against production on 2026-09-01, TWENTY-THREE
 * booster-weeks ever have, and twenty of those are one member. So the all-time
 * board on its own is one nobody currently reading can get onto today, which is
 * the opposite of a leaderboard — This Week is the one with a live race in it,
 * and it leads.
 *
 * ⚠️ AND THE SECOND BOARD IS "Proof of #40HPW" SINCE 2026-09-01, ONE ROW PER
 * MEMBER RATHER THAN ONE PER BOOSTER-WEEK. Reed's call. It was High Scores, the
 * ten biggest weeks ever recorded, which was the right table while there were
 * two of them; the collector's duration backfill made twenty-three, and a
 * top-ten by hours then printed one name ten times. It now lists every member
 * with at least one qualifying week, ranked by how many they have.
 *
 * ⚠️ AND THIS WEEK IS NOW A WEEK PICKER, which is the third thing the pair
 * needed: an all-time table names the great weeks and the live board names
 * this one, and until 2026-08-24 there was no way to look at any week in
 * between — including the one a reader had just missed. See pickerHtml.
 *
 * The arcade idiom is Reed's, and gold on anything over forty is what survives
 * of it: on Proof every row is gold by construction, because clearing forty is
 * the entry test rather than a marker applied afterwards. A repeated name used
 * to be authentic to a high-score table; collapsing the repeats is exactly what
 * the rename did, once the repeats stopped being a story and became a backfill.
 */
import { boosterPageHref } from '/assets/js/booster-link.js?v=ob-v555'
import { httpsUrl } from '/assets/js/cover-art.js?v=ob-v555'
import { htmlEscape } from '/assets/js/nostr-text.js?v=ob-v555'
import { reportButtonHtml } from '/assets/js/bug-link.js?v=ob-v555'
/* ⚠️ THE SAME WALL /show AND /episode RENDER, not a copy of it. It moved out of
 * functions/_shared/detail-page.js into a two-sided module for exactly this;
 * that file re-exports every name, so both Functions were untouched. A reader
 * who screenshots the wall here and on a show page must not be able to tell
 * them apart. */
import { renderSupporters, initShowMore, compact } from '/assets/js/supporter-wall.js?v=ob-v555'
/* ⚠️ EXACT BOOST COUNTS HERE, COMPACT SATS. On the wall a row is one of a
 * hundred and `1k` is plenty; here there are four rows and the count is the
 * disclosure itself — "35 boosts for listeners with no identity" is the claim
 * the section exists to make, and `1k` rounds the evidence away. */
import { num } from '/assets/js/boost-list.js?v=ob-v555'
import { rangeControl, sortControl } from '/assets/js/feed-controls.js?v=ob-v555'
/* ⚠️ THE SAME WEEK RULE THE ENDPOINT CUTS ON, not a second copy of it. That
 * module is two-sided for exactly this: the picker steps and enumerates weeks
 * without a round trip per press, and a Pacific week containing a DST
 * transition is 167 or 169 hours, so a client that stepped by a flat 604800
 * would drift an hour past every March and every November while still
 * producing Mondays. */
import { weekDateString, prevWeek, pacificWeekStart } from '/assets/js/pacific-week.js?v=ob-v555'
import { weekRailMode } from '/assets/js/rail-tile.js?v=ob-v555'
import { weekLabel, boardHtml, initials, COPY } from '/assets/js/hpw-board.js?v=ob-v555'
/* The picker's markup and delegate moved to week-picker.js on 2026-09-03, when
 * the chart boards on the Shows and Artists feeds needed the same stepper;
 * flipHtml is the same shape over the two stacked all-time boards. */
import { pickerHtml, flipHtml, wireWeekPicker, steppedWeek } from '/assets/js/week-picker.js?v=ob-v555'
/* The members' Weeks at #1 board — the Charts page's own, two-sided since the
 * same day, stacked behind Proof of #40HPW here. */
import { memberOnesBoardHtml } from '/assets/js/chart-board.js?v=ob-v555'
/* The share control: Post to Nostr, Copy link, Share image. A verb, mounted
 * onto each board after it is painted; the same module /hpw/<week> uses. */
import { mountShare } from '/assets/js/hpw-share.js?v=ob-v555'
import { lastAnswer, keepAnswer } from '/assets/js/last-answer.js?v=ob-v555'

const esc = htmlEscape
/* The weekly board's link button: the section's address on /charts, the
 * charts boards' own (Reed, 2026-12-05). */
const HPW_LINK = { url: 'https://onlyboosts.social/charts#hpw', title: 'Nostr Gang #40HPW Challenge' }
const HOURS_API = '/api/v1/members/hours'
const MEMBERS_API = '/api/v1/members'
const ROWS = 10
/* ⚠️ THE WALL IS CAPPED AT 100 AND SEARCH IS THE ROUTE TO EVERYONE ELSE.
 * Reed's call. On /show the wall holds one show's boosters — a median of one —
 * where site-wide it would hold 2,011, so an uncapped "Show N more" paints
 * nineteen hundred faces on one press. */
const WALL_CAP = 100

/* ⚠️ THREE VIEWS, BECAUSE THEY ARE THREE DIFFERENT PEOPLE. Sats ranks by
 * generosity and rewards one large boost; boosts rewards turning up; shows
 * rewards spreading it around. On the live corpus the leaders barely overlap,
 * so a single ordering would present one of them as "the" top member and hide
 * the other two stories. Reed's call.
 *
 * ⚠️ IT IS THE FEEDS' OWN `sortControl` NOW, not a segmented group of its own.
 * Reed's call, 2026-08-23: this is the same kind of choice the feeds' Sort pill
 * makes, so it is the same control. A second shape for one idea makes the site
 * look like two sites. */
const WALL_VIEWS = [
  ['chart', 'Chart rank'],
  ['sats', 'Most sats'],
  ['boosts', 'Most boosts'],
  ['shows', 'Most shows'],
]
/* ⚠️ `chart` IS THE DEFAULT — the OnlyBoosts Charts ordering: rank in sats +
 * rank in boosts + rank in SHOWS BOOSTED, summed, lowest total first (see
 * "The OnlyBoosts Charts" in docs/feeds.md). Reed's call, 2026-08-31,
 * superseding the 2026-08-23 breadth default: breadth stays in the formula as
 * both a component and the first tiebreaker, so the wall still rewards
 * listening across the network without presenting any single axis as "the"
 * story. The single-axis orderings are one press away. */
let wallView = 'chart'

/* ⚠️ THE RANGE MEANS WHEN THE BOOST WAS SENT, which is the reading
 * /api/v1/podcasts and every `#boosts` section give it, and NOT the air-date
 * reading /api/v1/episodes gives the same word. A member is in the 1W wall
 * because they boosted this week.
 *
 * All four, not the Boosts feed's three: that feed WALKS month archives to
 * cover a window, so a year is ~70 sequential requests before the first card.
 * This is one indexed query whatever the window, so 1Y costs nothing. */
const WALL_RANGES = [
  ['1w', '1W'],
  ['1m', '1M'],
  ['1y', '1Y'],
  ['all', 'All'],
]
let wallRange = 'all'

/* ⚠️ THE ROWS ARE A TWO-SIDED MODULE NOW. `weekLabel`, `weekTitle`, `weekSpan`,
 * `hours`, `initials`, `rowHtml` and `boardHtml` lived here until the share
 * cards shipped (2026-08-29) and moved to `hpw-board.js`, where the edge can
 * import them too: `/hpw/<week>` and the card page the collector screenshots
 * paint the same rows this tab does, from the same function. The picker, the
 * jump buttons and the Rules dialog are verbs and stay here. */

/* The picker's markup (pickerHtml) and its ⚠️ design record live in
 * week-picker.js since 2026-09-03; this file keeps only the state it steps. */

/* The stacked board at `stackIndex`, as markup. Proof's title is the flip
 * stepper where it was the plain name; the Weeks at #1 board is the Charts
 * page's, its rows' weeks wired as picker jumps (no weekHref). */
function stackBoardHtml() {
  const titleHtml = flipHtml(STACK, stackIndex)
  if (stackIndex === 0) {
    return boardHtml({
      board: 'all',
      // The words are hpw-board.js's COPY, shared with /hpw/high-scores.
      title: COPY.proofTitle,
      titleHtml,
      sub: COPY.proofSub(goalHours),
      members: proofData?.members || [],
      goal: goalHours,
      empty: COPY.emptyAll,
    })
  }
  if (!onesRows) {
    return `<section class="cb-board" data-cb-board="members-ones"><h3 class="cb-head">${titleHtml}</h3>` +
      `<p class="cb-empty">This board is unavailable right now.${reportButtonHtml('The #40HPW Weeks at #1 board did not load', '#40HPW boards')}</p></section>`
  }
  return memberOnesBoardHtml(onesRows, { titleHtml })
}

/* Paint the stack and mount the shown board's share button. ⚠️ THE SHARE KEY
 * FOR PROOF IS STILL `high-scores`, WHICH IS THE PATH RATHER THAN THE NAME:
 * /hpw/high-scores and high-scores.png are in the wild and the collector's
 * card bot screenshots that literal, so the URL did not move with the title
 * (2026-09-01). Weeks at #1 is a chart card: its image is the collector's
 * members-weeks-at-1 render and its link is this tab. */
function paintStack(root) {
  const stack = root.querySelector('[data-hpw-stack]')
  if (!stack) return
  stack.innerHTML = stackBoardHtml()
  const el = stack.firstElementChild
  if (!el) return
  if (stackIndex === 0) {
    mountShare(el, { key: 'high-scores', title: COPY.proofTitle, isLive: false })
  } else if (onesRows) {
    mountShare(el, {
      key: 'members-weeks-at-1', title: 'Weeks at #1', isLive: false,
      image: '/api/og/charts/members-weeks-at-1.png',
      link: 'https://onlyboosts.social/charts#hpw',
      alt: 'OnlyBoosts Charts: Members, Weeks at #1 on the 40 HPW board',
      tag: 'onlyboosts',
      filename: 'onlyboosts-charts-members-weeks-at-1.png',
      placeholder: 'Share your message about the OnlyBoosts Charts',
    })
  }
}

async function board(range, { signal, week } = {}) {
  const qs = new URLSearchParams({ range, limit: String(ROWS) })
  // Omitted for the live week, so the default board's URL is the one it has
  // always been and the edge cache is not split by a redundant parameter.
  if (week) qs.set('week', week)
  const resp = await fetch(`${HOURS_API}?${qs}`, {
    headers: { Accept: 'application/json' }, signal,
  })
  if (!resp.ok) throw new Error(`hours: HTTP ${resp.status}`)
  return resp.json()
}

/* ══ THE WEEK PICKER'S STATE ══
 * Four values, module-scoped because the boards are painted as markup and
 * re-painted wholesale, so nothing can be hung off a live element.
 *
 * ⚠️ `liveWeek` AND `firstWeek` COME OFF THE ENVELOPE, NEVER OFF `Date.now()`
 * OR A CONSTANT. The client and the edge would otherwise disagree about which
 * Monday it is for the eight hours a Pacific week is behind UTC, and the picker
 * would offer a "next week" the endpoint answers as the current one. */
let liveWeek = null      // the Monday the index is standing in
let firstWeek = null     // the oldest week with any boost at all; the ◀ floor
let shownWeek = null     // the week on screen
let goalHours = 40
/* ══ THE SECOND SLOT IS A STACK OF TWO BOARDS ══ (Reed's ask, 2026-09-03)
 * Proof of #40HPW and the members' Weeks at #1 — the board the Charts page
 * pairs with the 40 HPW board — share the pair's right-hand slot, and the
 * week picker's own stepper flips between them ("kind of like how you can
 * toggle between weeks"). Both are all-time boards; This Week keeps the left
 * slot to itself because it has the live race in it. `proofData` is the
 * hours endpoint's range=all envelope; `onesRows` is /api/v1/charts/members/
 * weeks-at-1's rows, or null when that fetch failed. */
const STACK = ['Proof of #40HPW', 'Weeks at #1']
let stackIndex = 0
let proofData = null
let onesRows = null
/* A reader stepping through weeks has several requests in flight and the slower
 * must not paint over the newer — the same guard `wallSeq` is. */
let weekSeq = 0

function weeklyBoardHtml(ws, members, isCurrent, empty) {
  return boardHtml({
    board: 'week',
    titleHtml: pickerHtml(ws, liveWeek, firstWeek),
    sub: COPY.weekSub(ws, isCurrent),
    members,
    goal: goalHours,
    empty,
  })
}

/* ⚠️ THE TITLE IS REPAINTED BEFORE THE FETCH, NOT AFTER IT. A press has to
 * register instantly or the reader presses again, and the week they asked for
 * is the one piece of information already in hand. What is NOT done is keeping
 * the previous week's rows under the new title: a failed fetch would then leave
 * last week's board sitting under this week's heading, which is the one outcome
 * this control must never produce. */
async function showWeek(root, ws, { scroll = false } = {}) {
  if (!root) return
  const mine = ++weekSeq
  shownWeek = ws
  const isCurrent = !liveWeek || ws >= liveWeek
  const paint = (html) => {
    const host = root.querySelector('[data-hpw-board="week"]')
    if (host) host.outerHTML = html
  }
  /* After the rows land, never on the loading paint: the address it shares is
     the week the SERVER resolved, and the loading board has no rows to share. */
  const share = () => {
    const el = root.querySelector('[data-hpw-board="week"]')
    if (el && shownWeek) mountShare(el, { key: weekDateString(shownWeek), title: `Week of ${weekLabel(shownWeek)}`, isLive: !liveWeek || shownWeek >= liveWeek, pageLink: HPW_LINK })
  }
  paint(weeklyBoardHtml(ws, [], isCurrent, 'Loading the board…'))
  if (scroll) root.querySelector('[data-hpw-board="week"]')?.scrollIntoView({ block: 'nearest' })
  try {
    const data = await board('week', { week: isCurrent ? null : weekDateString(ws) })
    if (mine !== weekSeq) return
    /* ⚠️ RENDER THE WEEK THE SERVER RESOLVED, NEVER THE ONE WE ASKED FOR. The
       endpoint clamps a future or unparseable week to the live one rather than
       erroring, so the two can legitimately differ, and the board must not
       print a heading its rows do not belong to. */
    shownWeek = data.week_start || ws
    goalHours = data.goal_hours || goalHours
    if (data.current_week) liveWeek = data.current_week
    if (data.first_week) firstWeek = data.first_week
    paint(weeklyBoardHtml(
      shownWeek, data.members || [], data.is_current !== false,
      data.is_current !== false ? COPY.emptyLive : COPY.emptyPast,
    ))
    share()
  } catch (err) {
    if (mine !== weekSeq) return
    console.warn('[hpw] week failed', err)
    /* The picker survives the failure, which is the point of repainting it
       rather than replacing the whole board with an error line: the way out of
       a week that will not load is the arrow beside its name. */
    paint(weeklyBoardHtml(shownWeek, [], isCurrent, 'This week could not be loaded.'))
    root.querySelector('[data-hpw-board="week"] .hpw-empty, [data-hpw-board="week"] .cb-empty')?.insertAdjacentHTML('beforeend',
      reportButtonHtml(`The #40HPW week could not be loaded: ${err?.message || err}`, '#40HPW boards'))
  }
}

/* The delegate that handles the picker, the jump buttons and the stack's
 * flip arrows is wireWeekPicker (week-picker.js); renderMembersBoards wires it
 * with this module's state. */

/* The wall's rows, in the shape renderSupporters reads. That function is the
 * server's, so its field names are D1 column names rather than the API's — the
 * adapter is here rather than in the endpoint, because the endpoint's shape is
 * the one every other caller already consumes. */
function wallRows(members) {
  return members.map((m) => ({
    booster_pubkey: m.pk,
    booster_npub: m.npub,
    display_name: m.name,
    name: null,
    picture: m.pic,
    sats: m.sats,
    boosts: m.boosts,
    shows: m.shows,
  }))
}

/* ⚠️ THE CONTROLS ARE BUILT ONCE AND MOVED, NEVER REBUILT. The wall's markup is
 * replaced wholesale on every change, so a control rendered inside it would be
 * destroyed by the repaint it just triggered — losing its open menu, its
 * listeners and the focus the reader is holding. `appendChild` moves a live
 * node, so state survives.
 *
 * They are the feeds' own `rangeControl` and `sortControl`, wrapped in the same
 * `.pcast-controls` row, so the wall's chrome and a feed's chrome are one
 * thing. Order matches the feeds: filters, then ordering. */
let wallControls = null
function mountWallControls(host, onChange) {
  if (wallControls) return wallControls
  wallControls = document.createElement('div')
  wallControls.className = 'pcast-controls'
  wallControls.append(
    rangeControl(wallRange, (key) => { wallRange = key; onChange() }, {
      options: WALL_RANGES,
      label: 'Filter members by when they boosted',
      titleFor: (key, label) => (key === 'all'
        ? 'Every boost in the index'
        : `Members who boosted in the last ${label.toLowerCase()}`),
    }),
    sortControl(WALL_VIEWS, wallView, (key) => { wallView = key; onChange() }, {
      title: 'Rank members by',
    }),
  )
  host.replaceChildren(wallControls)
  return wallControls
}

async function wall(sort, range, signal) {
  const qs = new URLSearchParams({ limit: String(WALL_CAP), sort, range })
  const resp = await fetch(`${MEMBERS_API}?${qs}`, {
    headers: { Accept: 'application/json' }, signal,
  })
  if (!resp.ok) throw new Error(`members: HTTP ${resp.status}`)
  const data = await resp.json()
  return Array.isArray(data?.members) ? data.members : []
}

/* The id the Rules dialog links to, and the only thing that makes that link
 * work — the section is client-rendered, so nothing in index.html can carry it. */
const BOTS_ID = 'boost-bots'

/* ⚠️ THE BOTS SECTION IS THE WALL'S EXCLUSION, SHOWN. `/api/v1/members` drops
 * six publisher keys from every ranked listing because each one stands in
 * for many listeners; `?publishers=1` asks for exactly those six, so what
 * the wall removes is named directly under it rather than silently missing.
 * Reed's call, 2026-08-23: "either way we need to be transparent about anything
 * we are NOT including on this page".
 *
 * ⚠️ AND IT IS CREDIT, NOT A DISCLOSURE NOTICE. These accounts are the only
 * reason a listener who wants no Nostr account is represented here at all, so
 * the section carries their totals and links to their pages the way any other
 * member's row does.
 */

/* What each key does, keyed by pubkey and maintained BY HAND, which is the same
 * discipline PUBLISHERS itself is under: naming an account a bot is a claim,
 * and nothing detects these automatically.
 *
 * ⚠️ A KEY WITH NO ENTRY STILL RENDERS. The server owns the list and this table
 * owns the prose, so a seventh publisher added to PUBLISHERS appears here with its
 * figures and no description — which is a row missing a sentence, where the
 * alternative is a bot the section quietly fails to disclose. */
const BOT_ROLES = {
  /* chadf_boostbot (f3bd42a9…) was the first entry until 2026-08-30. It is a
     node-watching bot, but the node is Chad's own and it publishes the boosts
     he SENDS, so it is one member's listening and now ranks like anyone's. The
     server's PUBLISHERS carries the reasoning. */
  d35ae076512c29b01a5b33aa764ed4db44a9d0bbd96009705f48101f6cfe76a2:
    'Publishes boosts sent to music feeds through a Lightning address.',
  c330881e28768381dd8bdfd274341dca0c5882c29b8642ea4bc82f7563264592:
    'Publishes for a Local Bitcoiners donor whose own boost produced no note.',
  '3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9':
    'Signs a note for a boost sent from this site by someone with no Nostr identity.',
  /* ⚠️ BOOSTMEBITCH IS ALSO AN APP A MEMBER CAN JOIN THROUGH, and that is not a
     contradiction: it signs under the donor's own key when they have one, and
     under this account when they do not. Exactly the arrangement above. */
  '3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408':
    'Signs a note for a boost sent from boostmebitch.com without a connected identity.',
  /* Boostr_Bot, 2026-09-10. Reed's wording: the one row that addresses the
     podcaster, because opting a show in is the reader's own move. */
  adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649:
    'Add a 1% split to boostr@getalby.com and it will post all your boosts to Nostr.',
  /* MSP_bot, 2026-10-02. Reed's wording, same day: Music Side Project's own,
     the same arrangement as Boostr_Bot and the same sentence shape, since
     opting a feed in is again the podcaster's move. */
  ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e:
    'Add a 1% split to musicsideproject@getalby.com, and it will post all your boosts to Nostr.',
  /* candr_boost_bot, 2026-10-20: Chad's node-watching bot, chadf-boostbot's
     shape, relaying listeners' boosts with the sender named in the text. */
  '978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36':
    "Posts the boosts received by Chad and Reed's node, naming the listener and their app.",
  /* BoostAfterBoost, 2026-10-29: candr_boost_bot's software on the Homegrown
     Hits / Bowl After Bowl node, the same sentence shape. */
  '48b9a2a96255f6b253f2fedffbeeaac1bdce5051daa546b198f800cb5535e80e':
    "Posts the boosts received by the Homegrown Hits and Bowl After Bowl node, naming the listener and their app.",
  /* libre-relay-bot, 2026-11-09: Chad's reader of the #SirLibre IRC channel,
     where Sir Libre's node announces each boost; the same sentence shape. */
  f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb:
    "Posts the boosts announced by Sir Libre's node in the #SirLibre IRC channel, naming the listener and their app.",
  /* Boost Me Buddy's site account, 2026-12-20: BoostMeBitch's arrangement
     one app over, so BoostMeBitch's sentence shape. */
  '0f49681278b9476945ab7860f2c700974f878ce9b8155ad893463336811739e8':
    'Signs a note for a boost sent from boostmebuddy.com by someone signed out or boosting anonymously.',
}

async function bots(signal) {
  /* Sorted by boosts rather than sats: lnaddress-music carries no sats figure at
     all, so a sats ordering puts the emptiest row in a fixed last place that
     reads as a ranking. */
  const resp = await fetch(`${MEMBERS_API}?publishers=1&sort=boosts&limit=20`, {
    headers: { Accept: 'application/json' }, signal,
  })
  if (!resp.ok) throw new Error(`publishers: HTTP ${resp.status}`)
  const data = await resp.json()
  return Array.isArray(data?.members) ? data.members : []
}

function botRowHtml(m) {
  const href = boosterPageHref(m.npub, m.pk)
  const name = m.name || (m.npub ? m.npub.slice(0, 12) + '…' : (m.pk || '').slice(0, 12) + '…')
  const pic = httpsUrl(m.pic)
  const face = pic
    ? `<img class="bots-face" src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="bots-face bots-face--none" aria-hidden="true">${esc(initials(m.name, m.pk))}</span>`
  const role = BOT_ROLES[m.pk]
  return `<li class="bots-row">` +
    (href ? `<a class="bots-link" href="${esc(href)}">${face}</a>` : face) +
    `<span class="bots-who">` +
      (href ? `<a class="bots-name" href="${esc(href)}">${esc(name)}</a>`
            : `<span class="bots-name">${esc(name)}</span>`) +
      (role ? `<span class="bots-role">${esc(role)}</span>` : '') +
    `</span>` +
    `<span class="bots-figs">` +
      `<span class="bots-fig">${esc(num(m.boosts))}<small> boosts</small></span>` +
      `<span class="bots-fig">${esc(compact(m.sats))}<small> sats</small></span>` +
    `</span>` +
  `</li>`
}

/* ⚠️ A FAILED FETCH LEAVES NOTHING BEHIND, and that is the one case worth
 * thinking about: an error line here would read as "something is being hidden
 * from you", which is the opposite of what the section is for. The claim it
 * makes is additive, so its absence costs a reader nothing they were promised.
 * The wall above is unaffected either way. */
async function paintBots(root) {
  try {
    const members = await bots()
    if (!members.length) return
    /* ⚠️ THE SAME HEAD MARKUP THE OTHER THREE SECTIONS SHIP. Reed's call,
       2026-08-23: the four blocks on this tab read as four loose things
       stacked in a column, so they now share one head structure and one set of
       rules rather than each styling its own heading. */
    root.id = BOTS_ID
    root.innerHTML =
      `<div class="mb-section-head"><h2>Shoutout to the Boost Bots</h2>` +
      /* ⚠️ TWO SENTENCES, AND THE LINK CARRIES THE REST. Reed's call,
         2026-08-23: the first version ran four and turned a short section into
         a paragraph with a list under it. What has to be said here is what
         these accounts are and that they are deliberately not ranked; why the
         rule exists, and what it costs, is /about#bots. */
      `<p class="mb-section-sub">These accounts publish boost notes for listeners whose apps do not. ` +
      `Their boosts count everywhere on this site, but they are left off the rankings above. ` +
      `<a class="bots-more" href="/docs/membership#bots" target="_blank" rel="noopener">How this works</a></p></div>` +
      `<ul class="bots-list">${members.map(botRowHtml).join('')}</ul>`
  } catch (err) {
    console.warn('[members] bots failed', err)
  }
}

/* The rules dialog. Wired once, alongside the boards, because it is the only
 * thing on this tab that is in the document before anything is fetched — a
 * reader can open it while the boards are still loading, or after they failed.
 *
 * ⚠️ ESCAPE AND THE SCRIM BOTH CLOSE IT, and focus goes back to the button that
 * opened it. Not a focus trap: this is five paragraphs and a close button, and
 * a trap that has to be escaped from is worse than a dialog you can tab past. */
function wireRules() {
  const modal = document.querySelector('[data-hpw-modal]')
  const open = document.querySelector('[data-hpw-rules]')
  if (!modal || !open || modal.dataset.wired) return
  modal.dataset.wired = '1'
  const show = () => {
    modal.hidden = false
    modal.querySelector('.hpw-modal-x')?.focus()
    document.addEventListener('keydown', onKey)
  }
  const hide = () => {
    modal.hidden = true
    document.removeEventListener('keydown', onKey)
    open.focus()
  }
  function onKey(e) { if (e.key === 'Escape') hide() }
  open.addEventListener('click', show)
  for (const el of modal.querySelectorAll('[data-hpw-close]')) el.addEventListener('click', hide)

  /* ⚠️ A LINK OUT OF THE DIALOG CLOSES IT FIRST. A bare in-page anchor scrolls
     the document behind the scrim, so the reader arrives at the right section
     with the rules still over it. Closing also returns focus to the Rules
     button, which is why focus is moved to the target explicitly afterwards.
     `getElementById`, never a selector built from the attribute: the value is
     markup here, but the same rule detail-page.js#revealHashTarget follows. */
  for (const el of modal.querySelectorAll('[data-hpw-goto]')) {
    el.addEventListener('click', () => {
      const target = document.getElementById(el.dataset.hpwGoto)
      hide()
      if (!target) return
      target.scrollIntoView({ behavior: 'smooth', block: 'start' })
      /* The section is a plain <section>, so it takes focus only if told it
         can; removed again so it never becomes a tab stop. */
      target.setAttribute('tabindex', '-1')
      target.focus({ preventScroll: true })
      target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true })
    })
  }
}

/**
 * Fill the Members tab's boards. Idempotent by a marker, because the tab can be
 * activated many times and this is one fetch pair.
 *
 * ⚠️ IT NEVER THROWS AND IT NEVER BLOCKS THE BOOSTS FEED BELOW IT. The boards
 * are the top of a tab whose bottom half is a working feed; a failed fetch
 * leaves the section saying so and costs the reader nothing else. Same
 * discipline as the podroll queries on /show.
 */
export async function renderMembersBoards(root) {
  if (!root || root.dataset.hpwState === 'done' || root.dataset.hpwState === 'loading') return
  root.dataset.hpwState = 'loading'
  /* ⚠️ THE LAST ANSWER FIRST (Reed, 2026-12-23; last-answer.js): the boards
     this browser opened on last time, if under a day old, paint at once in
     place of "Loading", and the fresh ones below replace them. Painted only:
     the picker, the flip and the share button are wired on the fresh paint. */
  const kept = lastAnswer('hpw:boards')
  // A copy that will not paint is dropped, not fatal (charts-block.js's note).
  let keptShown = false
  if (kept && kept.week && kept.all) {
    try {
      goalHours = kept.week.goal_hours || kept.all.goal_hours || 40
      proofData = kept.all
      onesRows = kept.ones ?? null
      root.innerHTML =
        weeklyBoardHtml(kept.week.week_start || null, kept.week.members || [], kept.week.is_current !== false, COPY.emptyLive) +
        `<div class="hpw-stack" data-hpw-stack></div>`
      paintStack(root)
      keptShown = true
    } catch (err) {
      console.warn('[hpw] kept boards would not paint', err)
    }
  }
  if (!keptShown) root.innerHTML = '<p class="hpw-empty">Loading the boards…</p>'
  // Before the fetch, so the rules open even if the boards never arrive.
  wireRules()
  /* ⚠️ ALSO BEFORE THE FETCH, and for the same reason. The lookup (in the
     Members section, above the wall, since 2026-09-03; it led the tab before)
     needs no data of its own, so a reader can find somebody while the boards
     are still loading or after they have failed. It is what this tab is FOR;
     making it wait on two leaderboards would be the old mistake in a new
     place. */
  /* THE WEEKLY BOARD OPENS ON THE WEEK THE HOMEPAGE'S #40HPW RAIL SHOWS
     (2026-11-29): last week's final board until Tuesday 08:00 Eastern
     (weekRailMode); the picker's forward arrow reaches this week. */
  const nowSec = Math.floor(Date.now() / 1000)
  const openWeek = weekRailMode(nowSec) === 'final' ? weekDateString(prevWeek(pacificWeekStart(nowSec))) : null
  try {
    const [week, all, ones] = await Promise.all([
      board('week', openWeek ? { week: openWeek } : {}), board('all'),
      /* The stack's second board, allowed to fail on its own: the flip then
         shows "unavailable" rather than taking Proof down with it. */
      fetch('/api/v1/charts/members/weeks-at-1', { headers: { Accept: 'application/json' } })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`charts: HTTP ${r.status}`))))
        .then((d) => (Array.isArray(d?.rows) ? d.rows : []))
        .catch((err) => { console.warn('[hpw] weeks-at-1 failed', err); return null }),
    ])
    keepAnswer('hpw:boards', { week, all, ones })
    const goal = week.goal_hours || all.goal_hours || 40
    goalHours = goal
    proofData = all
    onesRows = ones
    /* Read before the first paint, because `pickerHtml` needs all three to
       decide which arrow is disabled and whether there is a menu at all. */
    liveWeek = week.current_week || week.week_start || null
    firstWeek = week.first_week ?? null
    shownWeek = week.week_start || liveWeek
    root.innerHTML =
      weeklyBoardHtml(
        shownWeek, week.members || [], week.is_current !== false, COPY.emptyLive,
      ) +
      /* ⚠️ THE STACK IS A GRID CELL OF ITS OWN, so the shown board stretches
         to the row the way a bare board would (`.hpw-stack` is display:grid
         in index.html). */
      `<div class="hpw-stack" data-hpw-stack></div>`
    paintStack(root)
    /* After the first paint, and once: the arrows and the menu live inside
       markup this line just wrote, and the listener is delegated so it survives
       every repaint after it. The jump buttons on Proof AND on Weeks at #1
       both land here; a jump scrolls because those boards are BELOW the weekly
       one on a phone. */
    wireWeekPicker(root, {
      go: (ws, { jump } = {}) => showWeek(root, ws, { scroll: !!jump }),
      step: (dir) => {
        const to = steppedWeek(shownWeek || liveWeek, dir, { live: liveWeek, first: firstWeek })
        if (to) showWeek(root, to)
      },
      flip: (dir) => {
        stackIndex = (stackIndex + (dir === 'prev' ? STACK.length - 1 : 1)) % STACK.length
        paintStack(root)
      },
    })
    const weekEl = root.querySelector('[data-hpw-board="week"]')
    if (weekEl && shownWeek) mountShare(weekEl, { key: weekDateString(shownWeek), title: `Week of ${weekLabel(shownWeek)}`, isLive: !liveWeek || shownWeek >= liveWeek, pageLink: HPW_LINK })
    root.dataset.hpwState = 'done'
  } catch (err) {
    console.warn('[hpw] boards failed', err)
    // The kept boards stay rather than giving way to an error, and say what
    // they are; the next visit is the retry.
    if (keptShown) {
      root.insertAdjacentHTML('beforeend', '<p class="hpw-empty">These are the boards from your last visit; they could not be refreshed just now.' +
        reportButtonHtml(`The #40HPW boards did not refresh: ${err?.message || err}`, '#40HPW boards') + '</p>')
      root.dataset.hpwState = ''
      return
    }
    root.innerHTML = '<p class="hpw-empty">The boards are unavailable right now.' +
      reportButtonHtml(`The #40HPW boards did not load: ${err?.message || err}`, '#40HPW boards') + '</p>'
    // Not 'done': approaching the page again retries.
    root.dataset.hpwState = ''
  }
}

/**
 * Fill the Members page: the wall, then the bots. Its own entry point since
 * 2026-10-21, when the #40HPW boards went to the Charts page and the wall
 * stayed on /members; until then the boards painted both on their way out.
 * The two fail independently: a wall that cannot load leaves the bots to
 * paint, and the bots are never awaited, since the section explains what is
 * missing from the wall and must never be the thing that delays it.
 */
export async function renderMembersWall() {
  const wallRoot = document.querySelector('[data-members-wall]')
  if (wallRoot && wallRoot.dataset.wallState !== 'done') {
    wallRoot.dataset.wallState = 'done'
    try {
      /* Built before the first paint, so the controls are on screen while
         the first query is in flight rather than appearing under the
         reader's cursor when it lands. */
      const host = wallRoot.querySelector('[data-members-controls]')
      if (host) mountWallControls(host, () => paintWall(wallRoot))
      await paintWall(wallRoot)
    } catch (err) {
      console.warn('[members] wall failed', err)
      wallRoot.dataset.wallState = ''
    }
  }
  const botsRoot = document.querySelector('[data-members-bots]')
  if (botsRoot) paintBots(botsRoot)
}

/* ⚠️ EVERY REPAINT IS A QUERY, exactly as the ranked feeds' range and sort are.
 * Filtering the loaded hundred in the browser would rank a member against the
 * ninety-nine who happened to lead all-time, and could only ever find people
 * inside that prefix.
 *
 * `seq` guards the reply: a reader pressing 1W then 1M has two requests in
 * flight, and the slower one must not paint over the newer. */
let wallSeq = 0
async function paintWall(wallRoot) {
  const body = wallRoot.querySelector('[data-members-wall-body]') || wallRoot
  const controlsHost = wallRoot.querySelector('[data-members-controls]')
  const headHost = wallRoot.querySelector('[data-members-wall-head]')
  const mine = ++wallSeq
  try {
    const rows = wallRows(await wall(wallView, wallRange))
    if (mine !== wallSeq) return
    /* ⚠️ THE EMPTY CASE GOES THROUGH renderSupporters TOO, and that is not
       tidiness. A hand-written "nothing here" paragraph has no heading in it,
       so moving the head out left an untitled section; and it replaced the
       whole body, taking the shell and its lid with it — so a reader who
       narrowed to 1W and found nobody lost the range control that would have
       widened it again. The dead end was the bug, not the empty list. */
    body.innerHTML = renderSupporters(rows, {
          // ⚠️ "Members" HERE AND "Nostr Community" ON THE DETAIL PAGES.
          // One component, two words, deliberately: the protocol is not the
          // greeting, and a reader who has drilled into a show has chosen to
          // go deeper than one who just landed. See supporter-wall.js.
          heading: 'Top Members',
          id: 'members-wall',
          sectionClass: 'members-wall-section',
          metric: wallView,
          /* ⚠️ NO SUB-LINE. Reed's call, 2026-08-23. It said "Everyone who has
             boosted a show, all time. Top 100." — a definition the reader has
             already been given by the intro at the top of the tab, a window the
             range control beside it already names, and a cap nobody asked
             about. Three restatements in one line. `.show-section-sub:empty`
             is what keeps the empty <p> renderSupporters always emits from
             costing a blank line. */
          sub: '',
          empty: 'Nobody boosted a show in this range.',
        })
    /* ⚠️ THE HEADING IS LIFTED OUT OF THE SHELL. renderSupporters owns the word
       ("Members" here, "Nostr Community" on the detail pages) so it is rendered
       inside its section and moved, never written a second time up here where
       the two copies could disagree. The controls stay where the markup put
       them, as the shell's lid — a lid belongs to the box, not to the heading
       above it. */
    /* ⚠️ TWO SHAPES, BECAUSE renderSupporters HAS TWO. A populated wall wraps
       its heading in `.show-section-head`; the empty branch emits a bare <h2>.
       Selecting only the first left the empty view untitled. */
    const head = body.querySelector('.show-section-head') || body.querySelector('h2')
    if (headHost && head) headHost.replaceChildren(head)
    if (controlsHost) controlsHost.hidden = false
    // The wall ships its overflow hidden behind a "Show N more" button; the
    // handler is delegated, so one call covers every repaint.
    initShowMore()
  } catch (err) {
    if (mine !== wallSeq) return
    console.warn('[members] wall failed', err)
  }
}

/* The member lookup that sat between the Members heading and the wall from
 2026-08-23 to 2026-10-17 is gone: the nav bar's site search (nav-search.js,
 /search) finds members on every page. */
