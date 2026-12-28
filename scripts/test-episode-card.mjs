#!/usr/bin/env node
/**
 * Render the episode card against fixture data and assert on the HTML.
 *
 * ⚠️ THE POINT IS THE SHARED DEFINITION, not pixel review. The card is one
 * module now (assets/js/episode-card.js) rendered by four surfaces, two of them
 * at the edge where no browser is involved, so the thing worth checking
 * automatically is that the STRING is right: every fact present, every verb
 * emitted as an inert hook, and nothing third-party reaching an attribute
 * unescaped. Looking at it in a browser is a separate job and a human one.
 *
 * Run: node scripts/test-episode-card.mjs
 */
import assert from 'node:assert/strict'
import {
  buildEpisodes, episodeCardHtml, COPY, sortEpisodeItems, windowEpisodeItems, RANKED_SORTS, episodeRanks,
  CARD_PARTS, HOME_CARD_PARTS, boostRowsHtml, namesFrom,
}
  from '../assets/js/episode-card.js'
import { renderMessage, renderBioText, tidyBoostMessage, linkLabel, isImageUrl } from '../assets/js/nostr-text.js'
import { toEpisodeShape, normalizeBoosts, episodeApiToBoosts } from '../assets/js/ob-data.js'

let passed = 0
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── Fixtures ────────────────────────────────────────────────────────────────
// Shaped as /api/v1/episodes returns them, so the test exercises the exact chain
// every surface runs: episodeApiToBoosts → normalizeBoosts → toEpisodeShape →
// buildEpisodes → episodeCardHtml.
// A REAL npub, not a plausible-looking one. renderMessage verifies the bech32
// checksum before it will link an identifier — a corrupted npub would otherwise
// resolve to somebody else's profile — so a made-up string degrades to plain
// text and the mention assertion below silently tests nothing. This is
// OnlyBoosts' own identity, from the site-identity table in CLAUDE.md.
const HEX_A = '9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c'
const NPUB_A = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
const HEX_B = 'b'.repeat(64)

const records = [{
  guid: 'item-guid-1',
  title: 'The One About Value 4 Value',
  img: 'https://example.com/ep.jpg',
  date: 1_700_000_000,
  num: 42,
  url: 'https://fountain.fm/episode/abc',
  show: {
    guid: 'show-guid-1',
    title: 'A Podcast & "Friends"',
    img: 'https://example.com/show.jpg',
    art2: 'https://example.com/show-itunes.jpg',
    feed: 'https://example.com/feed.xml',
  },
  boosts: 3, boosters: 2, sats: 12_345, latest: 1_700_100_000,
  boosts_inline: [
    {
      id: 'e'.repeat(64), ts: 1_700_100_000, sats: 10_000, src: 'tag', client: 'Fountain',
      msg: 'Great one! see https://example.com/thing. and hi nostr:' + NPUB_A,
      booster: { pk: HEX_A, npub: NPUB_A, name: 'Alice <script>', pic: 'https://example.com/a.png' },
    },
    {
      id: 'f'.repeat(64), ts: 1_700_050_000, sats: 2_000, src: 'tag', client: 'Fountain',
      msg: '', booster: { pk: HEX_B, npub: null, name: null, pic: null },
    },
    {
      id: '0'.repeat(64), ts: 1_700_010_000, sats: 345, src: 'tag', client: 'Fountain',
      msg: 'thanks', booster: { pk: HEX_A, npub: NPUB_A, name: 'Alice <script>', pic: 'https://example.com/a.png' },
    },
  ],
}, {
  // The degenerate half of the corpus: no title, no art, no show, no enclosure.
  guid: 'item-guid-2',
  title: null, img: null, date: null, num: null, url: null,
  show: { guid: null, title: null, img: null, art2: null, feed: null },
  boosts: 1, boosters: 1, sats: 0, latest: 1_699_000_000,
  boosts_inline: [{
    id: '1'.repeat(64), ts: 1_699_000_000, sats: null, src: null, client: null, msg: null,
    booster: { pk: HEX_B, npub: null, name: null, pic: null },
  }],
}]

function build() {
  const { boosts, totals } = episodeApiToBoosts(records)
  const shaped = toEpisodeShape(normalizeBoosts({ boosts }))
  const items = buildEpisodes(shaped)
  for (const it of items) it.totals = totals.get(it.guid) || null
  return { items, profiles: shaped.profiles }
}

const { items, profiles } = build()
const byGuid = Object.fromEntries(items.map((it) => [it.guid, it]))
const html = episodeCardHtml(byGuid['item-guid-1'], { rank: 1, copy: COPY.other, profiles })
const bare = episodeCardHtml(byGuid['item-guid-2'], { rank: null, copy: COPY.other, profiles })

// ── The facts ───────────────────────────────────────────────────────────────
console.log('\nFacts the server must render:')

check('the episode title, linked to its own page', () => {
  assert.match(html, /<a class="pcast-title pcast-title-link" href="\/episode\/item-guid-1"/)
  assert.match(html, />The One About Value 4 Value</)
})

check('the show name, linked to its show page', () => {
  assert.match(html, /<a class="pcast-show pcast-show-link" href="\/show\/show-guid-1"/)
})

check('the air date, formatted en-US in UTC', () => {
  // 1_700_000_000 is 2023-11-14 22:13:20 UTC. A card rendered at the edge and
  // the same card rebuilt in the browser have to agree, so the locale is pinned.
  assert.match(html, /<div class="pcast-card-aired" title="Episode aired">Nov 14, 2023<\/div>/)
})

check('the artwork chain, as src + data-art2 + data-art3', () => {
  assert.match(html, /src="https:\/\/example\.com\/ep\.jpg"/)
  assert.match(html, /data-art2="https:\/\/example\.com\/show\.jpg"/)
  assert.match(html, /data-art3="https:\/\/example\.com\/show-itunes\.jpg"/)
})

check('the Nostr Stats line, from the server totals and not the rows', () => {
  assert.match(html, /<span class="ob-stats-label">Nostr Stats:<\/span>/)
  assert.match(html, /2 boosters/)
  assert.match(html, /3 boosts/)
})

check('the rank badge only when a rank was passed', () => {
  assert.match(html, /<div class="pcast-rank" aria-hidden="true">1<\/div>/)
  assert.doesNotMatch(bare, /pcast-rank/)
})

check('every boost note is in the document, not built on open', () => {
  assert.equal((html.match(/data-boost-note/g) || []).length, 3)
  assert.match(html, /data-event-id="e{64}"/)
  assert.match(html, new RegExp(`data-pubkey="${HEX_A}"`))
})

check('a boost message renders mentions and links', () => {
  assert.match(html, /<a class="nostr-mention" href="https:\/\/njump\.me\/npub1/)
  assert.match(html, /<a href="https:\/\/example\.com\/thing"/)
  // The trailing full stop is not part of the href.
  assert.doesNotMatch(html, /href="https:\/\/example\.com\/thing\."/)
})

check('the drawer is a <details>, so it opens with no JavaScript', () => {
  assert.match(html, /<details class="pcast-card-details"><summary class="pcast-drawer">/)
  assert.match(html, /Nostr Boosts:/)
})

check('"See all boosts" points at the episode page and is not hidden', () => {
  assert.match(html, /<a class="pcast-seeall" href="\/episode\/item-guid-1"/)
})

check('an untitled episode falls back rather than emitting a dead link', () => {
  assert.doesNotMatch(bare, /href="\/episode\//)
  assert.match(bare, /Untitled episode/)
  assert.match(bare, /pcast-card-media--none/)   // no art at all → the glyph
})

check('a booster with no kind-0 carries the Primal backfill hook', () => {
  assert.match(html, /data-pk="b{64}" data-missing="name pic"/)
  // …and one we do have is not marked.
  assert.doesNotMatch(html, new RegExp(`data-pk="${HEX_A}"`))
})

// ── The verbs ───────────────────────────────────────────────────────────────
console.log('\nVerbs the server must NOT activate:')

check('the boost pill is present, hidden, and carries no handler', () => {
  assert.match(html, /<button type="button" class="ob-boost-pill" hidden data-boost-episode/)
  assert.doesNotMatch(html, /onclick/)
})

check('the subscribe menu ships hidden with its links already rendered', () => {
  assert.match(html, /<div class="pcast-cardmenu" hidden data-subscribe-menu>/)
  assert.match(html, /href="https:\/\/castamatic\.com\/guid\/show-guid-1"/)
})

check('the per-boost menu and the hide control ship hidden and empty', () => {
  assert.match(html, /<div class="pcast-more" hidden data-boost-menu><\/div>/)
  assert.match(html, /class="pcast-drawer-close" type="button" hidden data-drawer-hide/)
})

check('the boost path gets primitives, not a serialized item', () => {
  assert.match(html, /data-show-guid="show-guid-1"/)
  assert.match(html, /data-feed-url="https:\/\/example\.com\/feed\.xml"/)
  assert.match(html, /data-boost-url="https:\/\/onlyboosts\.social\/episode\/item-guid-1"/)
  assert.match(html, /data-noun="episode"/)
})

check('⚠️ the rollup\'s synthetic show guid never leaves the client', () => {
  // item-guid-2 has no show, so toEpisodeShape files it under `unknown:item-guid-2`.
  // That key is for grouping; on 2026-09-03 it reached a signed boost note as
  // `podcast:guid:unknown:…` through data-show-guid → onBoostClick → the widget.
  assert.doesNotMatch(bare, /data-show-guid=/)
  assert.doesNotMatch(bare, /unknown/)
  assert.match(html, /data-show-guid="show-guid-1"/, 'a real guid still ships')
})

check('no inline event handler anywhere in either card', () => {
  for (const s of [html, bare]) {
    assert.doesNotMatch(s, /\son[a-z]+=/)
  }
})

check('the markup is balanced — every open tag is closed', () => {
  // A string builder cannot be trusted to nest by inspection, and a card is
  // eleven levels deep. Counting is crude and catches the one failure that
  // matters: a row that closes one <div> too few swallows the rest of the feed.
  for (const s of [html, bare]) {
    const opens = (s.match(/<(div|span|details|summary|a|button|p)\b[^>]*>/g) || [])
      .filter((t) => !t.endsWith('/>')).length
    const closes = (s.match(/<\/(div|span|details|summary|a|button|p)>/g) || []).length
    assert.equal(opens, closes, `${opens} opened, ${closes} closed`)
  }
})

// ── Escaping ────────────────────────────────────────────────────────────────
console.log('\nEscaping:')

check('a show title carrying markup is escaped in text and in attributes', () => {
  assert.match(html, /A Podcast &amp; &quot;Friends&quot;/)
  assert.doesNotMatch(html, /<script>/)
})

check('a display name carrying markup is escaped', () => {
  assert.match(html, /Alice &lt;script&gt;/)
})

// ── Ranking ─────────────────────────────────────────────────────────────────
console.log('\nRanking, shared by the three surfaces that hold their whole corpus:')

check('sortEpisodeItems orders by the requested key', () => {
  const sorted = sortEpisodeItems(items, 'sats')
  assert.equal(sorted[0].guid, 'item-guid-1')
  assert.equal(sortEpisodeItems(items, 'recent')[0].guid, 'item-guid-1')
})

check('⚠️ the chart sort stamps each item with its tuple standing, and episodeRanks reads it', () => {
  // Brute-forced from the fixture's own figures: rank in sats + rank in
  // boosts + rank in boosters, lowest first; the drawers open on this.
  const rk = (vals, v) => 1 + vals.filter((x) => x > v).length
  const S = items.map((it) => it.totalSats), B = items.map((it) => it.boosts.length), K = items.map((it) => it.distinctBoosters.length)
  const score = (it, i) => rk(S, S[i]) + rk(B, B[i]) + rk(K, K[i])
  const best = items.map((it, i) => [score(it, i), it.guid]).sort((a, b) => a[0] - b[0])[0][1]
  const sorted = sortEpisodeItems(items, 'chart')
  assert.equal(sorted[0].guid, best)
  assert.ok(sorted.every((it) => it._chart && Number.isInteger(it._chart.rank)))
  assert.equal(sorted[0]._chart.rank, 1)
  const ranks = episodeRanks(sorted, 'chart')
  assert.deepEqual(ranks, sorted.map((it) => it._chart))
  assert.equal(episodeRanks(sorted, 'recent'), null)
  assert.equal(episodeRanks(sortEpisodeItems(items, 'sats'), 'sats')[0].rank, 1)
})

check('⚠️ windowEpisodeItems windows on BOOST time and recomputes the figures', () => {
  // The one range reading, everywhere, since 2026-08-31. Its own micro-corpus,
  // so the expectations are exact: one item with boosts either side of the
  // cutoff (figures must shrink to the window's own), one with none inside it
  // (must drop out entirely).
  const mk = (guid, list) => ({
    boosts: list.map(([ts, sats, pk]) => ({ item_guid: guid, created_at: ts, sats, booster_pubkey: pk })),
    episodes: { [guid]: { item_guid: guid, podcast_guid: 'sh', title: guid, published: 1_000 } },
    shows: { sh: { podcast_guid: 'sh', title: 'Show' } },
  })
  const built = buildEpisodes({
    boosts: [
      ...mk('in-and-out', [[2_000, 50, 'a'], [2_100, 25, 'a'], [500, 999, 'b']]).boosts,
      ...mk('all-before', [[400, 10, 'c'], [450, 10, 'c']]).boosts,
    ],
    episodes: { ...mk('in-and-out', []).episodes, ...mk('all-before', []).episodes },
    shows: mk('x', []).shows,
  })
  assert.equal(windowEpisodeItems(built, 0).length, 2, 'no cutoff → untouched')

  const windowed = windowEpisodeItems(built, 1_000)
  assert.equal(windowed.length, 1, 'an item with no boost in the window drops out')
  const it = windowed[0]
  assert.equal(it.guid, 'in-and-out')
  assert.equal(it.boosts.length, 2, 'the out-of-window boost is gone from the drawer corpus')
  assert.equal(it.totalSats, 75, 'sats are the window’s own, not all-time')
  assert.equal(it.distinctBoosters.length, 1, 'boosters recount over the window')
  assert.equal(it.latest, 2_100)
  assert.equal(it.totals, null, 'the all-time API aggregates are dropped')
  // The original is untouched: windowing copies, never mutates.
  const original = built.find((b) => b.guid === 'in-and-out')
  assert.equal(original.boosts.length, 3)
  assert.equal(original.totalSats, 1_074)
})

check('RANKED_SORTS covers exactly the quantitative sorts', () => {
  // `chart` joined on 2026-08-31: a composite standing is quantitative, so a
  // chart card prints its position. scripts/test-charts.mjs owns the rest.
  assert.deepEqual([...RANKED_SORTS].sort(), ['boosts', 'chart', 'count', 'sats'])
})

// ── Card variants ───────────────────────────────────────────────────────────
//
// Two surfaces show less of the card, and both are cases CLAUDE.md's rendering
// rule names as legitimately different: "which figures are meaningful" and
// "which sections exist". These assert that the parts really do drop out AND
// that nothing else moves with them.
console.log('\nCard variants:')

// The two live variants: /episode's community drawer and /booster's episode list.
const community = episodeCardHtml(byGuid['item-guid-1'], {
  rank: 1, copy: COPY.other, profiles, parts: { stats: true, layout: 'compact' },
})
const booster = episodeCardHtml(byGuid['item-guid-1'], {
  rank: 1, copy: COPY.other, profiles, parts: { stats: false, layout: 'compact' },
})

check('compact drops the player and the ⋮ menu, and rails the pill', () => {
  assert.doesNotMatch(community, /<audio/)
  assert.doesNotMatch(community, /pcast-cardmenu/)
  assert.match(community, /<div class="pcast-card-rail">(<button type="button" class="ob-fav-pill"[^>]*>.*?<\/button>)?<button type="button" class="ob-boost-pill"/)
  // The rail is a child of the head, so it can stretch to the head's height —
  // which is what centres the pill vertically.
  assert.match(community, /pcast-card-head[\s\S]*pcast-card-rail/)
})

check('compact keeps everything that is not a verb or a duplicate', () => {
  assert.match(community, /pcast-card-head/)
  assert.match(community, /<details class="pcast-card-details">/)
  assert.match(community, /Nostr Stats:/)          // community-scoped, so meaningful
  assert.match(community, /data-boost-note/)       // the notes still ship
  assert.match(community, /pcast-seeall/)
})

check('stats:false drops the figures without leaving an empty row', () => {
  assert.doesNotMatch(booster, /Nostr Stats:/)
  assert.doesNotMatch(booster, /2 boosters/)
  // .pcast-meta carries a top margin, so an empty one is a gap that reads as a
  // mistake. The pill has moved to the rail, so there is nothing left to hold.
  assert.doesNotMatch(booster, /<div class="pcast-meta pcast-nstats">/)
  assert.match(booster, /class="ob-boost-pill"/)
})

check('the feed layout — pill on the stats line, ⋮ present, no player', () => {
  assert.match(html, /Nostr Stats:/)
  // ⚠️ NO <audio> ON ANY LAYOUT since 2026-09-03; the episode page has it.
  assert.doesNotMatch(html, /<audio/)
  assert.match(html, /pcast-cardmenu/)
  assert.doesNotMatch(html, /pcast-card-rail/)
  // The pill closes the stats row rather than standing alone.
  assert.match(html, /3 boosts<\/span><span class="pcast-dot" aria-hidden="true">·<\/span><span>2 boosters<\/span>(<button type="button" class="ob-fav-pill"[^>]*>.*?<\/button>)?<button type="button" class="ob-boost-pill"/)
})

// The homepage's variant: the whole card, the drawer's rows fetched on open.
const home = episodeCardHtml(byGuid['item-guid-1'], {
  rank: 1, copy: COPY.other, profiles, parts: HOME_CARD_PARTS,
})

check('the default drawer is inline, and the homepage declares lazy off the same table', () => {
  assert.equal(CARD_PARTS.drawer, 'inline')
  assert.equal(HOME_CARD_PARTS.drawer, 'lazy')
  assert.equal(HOME_CARD_PARTS.layout, CARD_PARTS.layout)
  assert.equal(HOME_CARD_PARTS.stats, CARD_PARTS.stats)
})

check('a lazy drawer ships no rows, keeps the <details>, the faces and the footer', () => {
  assert.equal((home.match(/data-boost-note/g) || []).length, 0)
  assert.match(home, /<details class="pcast-card-details"><summary class="pcast-drawer">/)
  assert.match(home, /Nostr Boosts:/)
  assert.match(home, /pcast-avatars/)
  assert.match(home, /<div class="pcast-details" data-lazy-boosts>/)
  assert.match(home, /<a class="pcast-seeall" href="\/episode\/item-guid-1"/)
  assert.match(home, /data-drawer-hide/)
})

check('a lazy drawer changes nothing outside the drawer body', () => {
  const outside = (s) => s.replace(/<div class="pcast-details"[\s\S]*?<\/details>/, '')
  assert.equal(outside(home), outside(html))
})

check('the rows a lazy drawer fetches render through the same function, byte for byte', () => {
  // What episode-card-actions.js#fillLazyDrawer does with the endpoint's answer:
  // rows newest-first, the profile names, then boostRowsHtml. The result has to
  // be exactly the rows the inline card carried, or the two variants have forked.
  const item = byGuid['item-guid-1']
  const rows = [...item.boosts].sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
  const fetched = boostRowsHtml(rows, profiles, namesFrom(profiles))
  const inline = html.match(/<div class="pcast-details">([\s\S]*?)<div class="pcast-details-foot">/)[1]
  assert.equal(fetched, inline)
  assert.equal((fetched.match(/data-boost-note/g) || []).length, 3)
})

// ── Message truncation ──────────────────────────────────────────────────────
console.log('\nMessage length:')

check('a long boost message is not cut at 420', () => {
  // 420 clipped 6.9% of real messages, measured over the 2,000 most recent
  // boosts. That was the server renderer's number and it reached the feeds when
  // the card became one definition, where nothing had truncated before.
  const long = 'x'.repeat(1200)
  const out = renderMessage(long, new Map())
  assert.ok(out.length >= 1200, `rendered ${out.length} characters of 1200`)
  assert.doesNotMatch(out, /…/)
})

check('a pathological message is still bounded', () => {
  const huge = 'y'.repeat(9000)
  const out = renderMessage(huge, new Map())
  assert.ok(out.length < 2100, `rendered ${out.length} characters — the cap is not holding`)
  assert.match(out, /…$/)
})

// ── Line structure and URLs in a boost message ──────────────────────────────
// ⚠️ ADDED 2026-08-21 BECAUSE THIS SITE'S OWN NOTES RENDERED WORST OF ALL. A
// boost note is multi-line and opens with an image URL; `renderMessage` ran the
// text through `truncate`, which collapses ALL whitespace, so every line
// arrived as one run-on paragraph — with `white-space: pre-wrap` already set on
// all three message classes, so the CSS had been ready the whole time.
console.log('\nLine structure and URLs:')

const NOTE = [
  'https://i.nostr.build/iQ4vHJ88xTrGZ36eey9lWJ.png',
  '⚡Just boosted 100 sats 📱 via onlyboosts.social',
  '💬 "still testing',
  'on a second line',
  'and a third"',
  '',
  '🎙️ Chad and Reeds Podcast • 003. Dimly LIT',
  'https://onlyboosts.social/episode/2c0b0505',
].join('\n')

check('the author\u2019s line breaks survive', () => {
  // The banner and the episode link are app boilerplate and come off
  // (2026-11-07), and since 2026-11-25 so does this site's own template
  // around the message (`stripOwnTemplate`): the booster's three lines remain,
  // with two breaks between them.
  const out = renderMessage(NOTE, new Map())
  assert.equal(out, 'still testing\non a second line\nand a third')
  assert.equal((out.match(/\n/g) || []).length, 2, 'newlines were collapsed')
})

check('the banner since 2026-12-05 comes off too', () => {
  const out = renderMessage(NOTE.replace('https://i.nostr.build/iQ4vHJ88xTrGZ36eey9lWJ.png',
    'https://onlyboosts.social/assets/note-banner-boost-2026-12.png'), new Map())
  assert.equal(out, 'still testing\non a second line\nand a third')
})

// The note format of 2026-12-28 (Reed's; the site, OnlyBoosts Radio and the
// Boostbot): no banner, no 🎙️ line, blocks parted by blank lines. The card
// shows the From line and the message, and nothing the card already says.
check('the new note format reads down to the From line and the message', () => {
  const site = ['⚡Boosted 420 sats 📱 via onlyboosts.social', '⚠️ 1 of 4 splits paid', '', 'still testing', 'on a second line',
    '', '🎵 All On A Mission - Rollz and Dice', 'https://onlyboosts.social/episode/f9f3cd59', 'nostr:nevent1qvzqqqpxqupzqw585xwgq82hzydsj'].join('\n')
  assert.equal(tidyBoostMessage(site), 'still testing\non a second line')
  const bot = ['⚡Boosted 5,000 sats 📱 via Pod Monster', '', '👤 From Adam', '', 'Nice version 💜', '', '🎵 Eleanor Rigby',
    'https://onlyboosts.social/episode/8bcebfb8'].join('\n')
  assert.equal(tidyBoostMessage(bot), '👤 From Adam\n\nNice version 💜')
  assert.equal(tidyBoostMessage('⚡Boosted 100 sats 📱 via OnlyBoosts Radio\n\nhttps://onlyboosts.social/episode/27b4ffad'), '')
  assert.equal(tidyBoostMessage('⚡Boosted 100 sats 📱 via onlyboosts.social\n\nhttps://onlyboosts.social/playlist/287e27fa'), '', 'a playlist link too')
  assert.equal(tidyBoostMessage('⚡Boosted 📱 via BoostMeBitch\n\n👤 From ChadF\n\nhi'), '👤 From ChadF\n\nhi')
  // A 🎵 line that is the message's own, not the tail's, stays.
  assert.equal(tidyBoostMessage('⚡Boosted 21 sats 📱 via onlyboosts.social\n\nlove it\n🎵 la la\n\nhttps://onlyboosts.social/episode/x'), 'love it\n🎵 la la')
  // Not the first line: someone else's words, left alone.
  assert.equal(tidyBoostMessage('I said\n⚡Boosted 100 sats here'), 'I said\n⚡Boosted 100 sats here')
})

// ⚠️ REVERSED 2026-11-07, Reed's ask: a shared GIF shows as the GIF, in a
// bounded box (`a.msg-media` in theme.css). It was a link from 2026-08-21.
const GIF_NOTE = [
  '⚡ Boost ⚡',
  '',
  'J-dog me to boost. Just following instructions.',
  'https://media.giphy.com/media/igsvLnrCpT6NQftbBd/giphy.gif',
  '',
  'Matt Finlay boosted 210 sats → Chad and Reeds Podcast',
  '📻 013. Leveling up',
  '',
  'https://podcastindex.org/podcast/7968805',
  'https://www.boostmebuddy.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53&episode=4fe8a3be',
  '',
  'https://www.boostmebuddy.com/api/og/boost.png?art=https%3A%2F%2Fx.jpg&title=Chad&sats=210',
  '',
  'nostr:nevent1qvzqqqpxqupzqr6fdqf83w28d9z6k7rq7trsp960s7xwnwq4ttvfx33nx6q3ww0gqy28wumn8ghj7un9d3shjtnyv9k',
].join('\n')

check('an image URL the booster chose renders as the picture, in the media box', () => {
  const out = renderMessage(GIF_NOTE, new Map())
  assert.match(out, /<a class="msg-media" href="https:\/\/media\.giphy\.com\/[^"]+giphy\.gif"[^>]*><img src="https:\/\/media\.giphy\.com\/[^"]+" alt="" loading="lazy"/)
  // The block swallows one break on either side, so no empty line opens up.
  assert.match(out, /instructions\.<a class="msg-media"/)
  // Since 2026-12-23 the template's summary under it comes off too (Reed:
  // "mostly just the message"), so the picture ends the message.
  assert.ok(out.endsWith('</a>'), out.slice(-60))
})

check('app boilerplate comes off: share card, banner, listen links, the Find-it line', () => {
  const out = renderMessage(GIF_NOTE, new Map())
  assert.doesNotMatch(out, /podcastindex|boostmebuddy|og\/boost\.png|nevent/)
  // The "⚡ Boost ⚡" family's header, summary and 📻 line, since 2026-12-23
  // (stripAppTemplate; test-boost-row.mjs holds the families).
  assert.doesNotMatch(out, /⚡ Boost ⚡|boosted 210 sats|📻/)
  assert.doesNotMatch(renderMessage(NOTE, new Map()), /<img|nostr\.build|onlyboosts\.social\/episode/)
  const bot = tidyBoostMessage('hi\n\nX boosted 1 sats → S\n📻 E\n🎧 Find it on Castamatic\nhttps://castamatic.com/guid/31e6\n\nhttps://tardbox.com/og/boost.png?art=a')
  assert.equal(bot, 'hi\n\nX boosted 1 sats → S\n📻 E')
  assert.equal(tidyBoostMessage('🔗 https://fountain.fm/show/Q48W\n\n#LB'), '#LB')
})

check('a listen link inside the booster\u2019s own sentence stays', () => {
  const msg = 'listen to https://fountain.fm/episode/abc it is great'
  assert.equal(tidyBoostMessage(msg), msg)
  assert.match(renderMessage(msg, new Map()), /<a href="https:\/\/fountain\.fm\/episode\/abc"[^>]*>fountain\.fm\/episode\/abc<\/a>/)
})

check('a message with nothing to strip is returned as the same string', () => {
  const msg = 'plain https://example.com/a  text\n\n\n\nend'
  assert.equal(tidyBoostMessage(msg), msg)
})

check('a link reads as its host and path, the full URL in href and title', () => {
  const out = renderMessage('see https://www.youtube.com/@AI-archwizard.', new Map())
  assert.match(out, /<a href="https:\/\/www\.youtube\.com\/@AI-archwizard" title="https:\/\/www\.youtube\.com\/@AI-archwizard"[^>]*>youtube\.com\/@AI-archwizard<\/a>\.$/)
  assert.equal(linkLabel('https://example.com/'), 'example.com')
  assert.ok(linkLabel('https://example.com/' + 'a'.repeat(100)).length <= 48)
})

check('an image is decided by the path, never by a query string', () => {
  assert.ok(isImageUrl('https://x.test/a.GIF'))
  assert.ok(!isImageUrl('https://x.test/page?img=a.gif'))
  assert.ok(!isImageUrl('javascript:alert(1).gif'))
})

check('⚠️ a javascript: or data: URL still reaches no href', () => {
  const out = renderMessage('javascript:alert(1).png and data:image/png;base64,AAAA.png', new Map())
  assert.doesNotMatch(out, /<img/)
  assert.doesNotMatch(out, /href="javascript:/)
  assert.doesNotMatch(out, /href="data:/)
})

check('blank-line runs collapse so a padded note cannot push the card apart', () => {
  const out = renderMessage('top' + '\n'.repeat(9) + 'bottom', new Map())
  assert.equal(out, 'top\n\nbottom')
})

check('spaces and tabs still collapse; only the newline survives', () => {
  assert.equal(renderMessage('a   \t  b', new Map()), 'a b')
})

// ── Bio mentions ────────────────────────────────────────────────────────────
console.log('\nBio mentions:')

check('a mention is an njump link, not a bare span', () => {
  const out = renderBioText(`hi ${NPUB_A} and bye`, new Map())
  assert.match(out, /<a class="bs-mention" href="https:\/\/njump\.me\/npub1/)
  assert.match(out, /<span class="bs-mention-name">/)
  // The hooks booster-page.js#fillMention patches through must survive.
  assert.match(out, new RegExp(`data-pk="${HEX_A}"`))
  assert.match(out, /class="bs-mention-pic is-blank"/)
})

check('a bare npub with a bad checksum stays text', () => {
  const out = renderBioText('hi npub1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzsg7hg4y', new Map())
  assert.doesNotMatch(out, /bs-mention/)
})

// The quoted receipt is not shown (2026-10-29): the drawer's message is the
// same renderMessage, so the reference comes off here too.
check('a trailing receipt reference is not rendered', () => {
  const out = renderMessage('nice one\n\nnostr:nevent1qvzqqqpxqupzpwrxeemtukuzv62esqjgxg4cmaxrs9sgl7j6tdrufuaturv0wea9qqsgp2l6kd4fkme2vmdt82ak2use8rjulx99q74hs4wm4gj92d3e8sq3w7lvk', new Map())
  assert.equal(out, 'nice one')
  assert.equal(renderMessage('nostr:nevent1qvzqqqpxqupzpwrxeemtukuzv62esqjgxg4cmaxrs9sgl7j6tdrufuaturv0wea9qqsgp2l6kd4fkme2vmdt82ak2use8rjulx99q74hs4wm4gj92d3e8sq3w7lvk', new Map()), '')
})

console.log(`\n${passed} assertions passed${process.exitCode ? ' (with failures above)' : ''}.`)
