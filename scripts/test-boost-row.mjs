#!/usr/bin/env node
/**
 * Render the boost row against fixture data and assert on the HTML.
 *
 * ⚠️ THE POINT IS THE TWO-SIDED CONTRACT. assets/js/boost-list.js is rendered by
 * the edge (three Pages Functions, over D1 rows) and by the browser
 * (assets/js/boost-section.js, over /api/v1 records) — and the two have to
 * produce the SAME BYTES, or a reader who re-sorts watches half the list change
 * shape under them. The rows come from different query shapes, so the assertion
 * that matters is the round trip: a D1 row, through boostRecord and back through
 * rowsFromRecords, must render character for character as the D1 row did.
 *
 * The rest is what test-episode-card.mjs checks for the other shared component:
 * every fact present, every verb emitted as an inert hook, and nothing
 * third-party reaching an attribute unescaped.
 *
 * Run: node scripts/test-boost-row.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderMessage, stripNoteRefs, tidyBoostMessage, BOT_SIGNERS } from '../assets/js/nostr-text.js'
import {
  renderBoosts, boostRows, rowsFromRecords, sortBoostRows, filterBoostRows,
  searchBoostRows, filterBoostShow, BOOST_SORTERS, CONTROLS_MIN,
} from '../assets/js/boost-list.js'
import { boostRecord, PUBLISHERS } from '../functions/api/v1/_common.js'

let passed = 0
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// A REAL npub, not a plausible-looking one: renderMessage verifies the bech32
// checksum before it will link an identifier, so a made-up string degrades to
// plain text and the mention assertion below would silently test nothing. This
// is OnlyBoosts' own identity, from the site-identity table in CLAUDE.md.
const HEX_A = '9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c'
const NPUB_A = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
const HEX_B = 'b'.repeat(64)

/* Fixtures in the D1 row shape, as BOOST_SELECT returns it — every column the
 * three page queries can join, including the ones only one of them selects. */
const dbRows = [
  {
    event_id: 'a'.repeat(64), booster_pubkey: HEX_A, booster_npub: NPUB_A,
    created_at: 1_700_100_000, sats: 10_000, amount_source: 'tag',
    podcast_guid: 'show-guid-1', item_guid: 'item-guid-1', item_url: null, client: 'Fountain',
    message: 'Great one! see https://example.com/thing and hi nostr:' + NPUB_A,
    p_title: 'A Podcast & "Friends"', p_image: null, p_feed: null,
    e_title: 'The One About <Value>', e_image: null, e_pub: 1_700_000_000,
    e_num: 42, e_url: null,
    // ⚠️ `client` AND `client_id` ARE DIFFERENT FACTS and both are on this row.
    // The first is the raw NIP-89 tag as signed (1.3% of the corpus); the
    // second is the collector's derivation, and it is the one the chip prints.
    client_id: 'fountain', client_via: null,
    pr_name: 'alice', pr_dname: 'Alice <script>', pr_pic: 'https://example.com/a.png',
  },
  {
    // No npub, no name, no picture, no message, no episode — the degraded row
    // every one of these surfaces has to keep rendering.
    event_id: 'c'.repeat(64), booster_pubkey: HEX_B, booster_npub: null,
    created_at: 1_690_000_000, sats: 0, amount_source: null,
    podcast_guid: null, item_guid: null, item_url: null, client: null, message: null,
    p_title: null, p_image: null, p_feed: null,
    e_title: null, e_image: null, e_pub: null, e_num: null, e_url: null,
    // Unattributable: none of the collector's three signals fired. ~0.2% of the
    // corpus, and the row must render with no chip rather than guessing.
    client_id: null, client_via: null,
    pr_name: null, pr_dname: null, pr_pic: null,
  },
  {
    // A titleless episode's boost: the episode chip renders unlinked, and the
    // air date is missing, which is what the `episode` sort has to sink.
    event_id: 'd'.repeat(64), booster_pubkey: HEX_B, booster_npub: null,
    created_at: 1_695_000_000, sats: 210, amount_source: 'msats',
    podcast_guid: 'show-guid-2', item_guid: 'https://feed.example/ep/7', item_url: null,
    client: null, message: 'nice',
    p_title: 'Another Show', p_image: null, p_feed: null,
    e_title: 'A Track', e_image: null, e_pub: null, e_num: null, e_url: null,
    // A relayed boost: published by the bot, originated in Castamatic. The chip
    // names the PUBLISHER (Reed's call, 2026-08-24), so `client_via` must not
    // reach it.
    client_id: 'chadf-boostbot', client_via: 'castamatic',
    pr_name: 'bob', pr_dname: null, pr_pic: 'javascript:alert(1)',
  },
]

const names = new Map([[HEX_A, 'Alice']])

// The three call sites, exactly as the Functions pass them.
const SURFACES = {
  show: { noun: 'episode', showTarget: true, linkBooster: true, showShow: false },
  episode: { noun: 'episode', showTarget: false, linkBooster: true, showShow: false },
  booster: { noun: 'episode', showTarget: true, linkBooster: false, showShow: true },
}

// ── The two-sided contract ──────────────────────────────────────────────────

check('a row survives the round trip through the published record shape', () => {
  const roundTripped = rowsFromRecords(dbRows.map(boostRecord))
  for (const [surface, opts] of Object.entries(SURFACES)) {
    const fromDb = boostRows(dbRows, names, opts)
    const fromApi = boostRows(roundTripped, names, opts)
    assert.equal(fromApi, fromDb, `${surface}: the edge and the browser disagree`)
  }
})

check('a partial boost shows its splits count beside the figure, quietly (Reed, 2026-12-29)', () => {
  const base = { ...dbRows[dbRows.length - 1], event_id: 'e'.repeat(64), sats: 37 }
  const row = (message) => boostRows([{ ...base, message }], names, SURFACES.show)
  const html = row('⚡Boosted 37 sats 📱 via onlyboosts.social · 6 of 10 splits paid\n\ntesting')
  assert.match(html, /<span class="ob-boost-splits">\(6 of 10 splits paid\)<\/span>/)
  assert.ok(html.indexOf('ob-boost-splits') > html.indexOf('ob-boost-sats') && html.indexOf('ob-boost-splits') < html.indexOf('ob-boost-via'), 'between the sats and the app')
  assert.ok(!/<p[^>]*>[^<]*splits paid/.test(html.slice(html.indexOf('note-body'))), 'and not again in the message')
  assert.match(row('⚡Just boosted 37 sats 📱 via onlyboosts.social\n⚠️ 6 of 10 splits paid\n\n💬 "hi"'), /\(6 of 10 splits paid\)/, 'the older note too')
  assert.ok(!row('⚡Boosted 37 sats 📱 via onlyboosts.social\n\ntesting').includes('ob-boost-splits'), 'a whole boost: nothing')
  assert.ok(!row('I said · 1 of 2 splits paid').includes('ob-boost-splits'), 'someone else\'s words: nothing')
  assert.ok(!boostRows([{ ...base, sats: 0, message: '⚡Boosted 📱 via x · 1 of 2 splits paid' }], names, SURFACES.show).includes('ob-boost-splits'), 'no figure, no count')
  const feed = readFileSync(new URL('../assets/js/boosts-feed.js', import.meta.url), 'utf8')
  assert.match(feed, /const sp = splitsPaidOf\(b\.msg\)/, 'the Boosts feed card reads it the same way')
  const css = readFileSync(new URL('../assets/css/boosts-thread.css', import.meta.url), 'utf8')
  assert.match(css, /\.ob-boost-splits,\s*\.ob-boost-via \{\s*color: var\(--muted\);/)
})

check('display_name survives the round trip, not just name', () => {
  const [rec] = dbRows.map(boostRecord)
  assert.equal(rec.booster.dname, 'Alice <script>', 'boostRecord dropped display_name')
  const [row] = rowsFromRecords([rec])
  assert.equal(row.pr_dname, 'Alice <script>')
  // The rendered label is display_name, not name — that is the whole reason
  // `dname` was added to the record.
  assert.match(boostRows([row], names, SURFACES.show), /Alice &lt;script&gt;/)
})

check('the air date survives, so the episode sort has something to order on', () => {
  const rows = rowsFromRecords(dbRows.map(boostRecord))
  assert.equal(rows[0].e_pub, 1_700_000_000)
  assert.equal(rows[2].e_pub, null)
})

// ── Facts ───────────────────────────────────────────────────────────────────

check('the message renders its links and its mention chip', () => {
  const html = boostRows([dbRows[0]], names, SURFACES.show)
  assert.match(html, /href="https:\/\/example\.com\/thing"/)
  assert.match(html, /class="nostr-mention"[^>]*>@Alice</)
})

check('an unresolved mention carries the hook the Primal backfill reads', () => {
  const html = boostRows([dbRows[0]], new Map(), SURFACES.show)
  assert.match(html, new RegExp(`data-pk="${HEX_A}" data-missing="name"`))
})

check('the episode links to its page, and does not when it has no title', () => {
  assert.match(boostRows([dbRows[0]], names, SURFACES.show),
    /<a class="ob-boost-ep" href="\/episode\/item-guid-1">The One About &lt;Value&gt;<\/a>/)
  // No episode at all → no chip, not a chip reading "the episode".
  assert.doesNotMatch(boostRows([dbRows[1]], names, SURFACES.show), /ob-boost-ep/)
})

check('the show is named on /booster and nowhere else', () => {
  assert.match(boostRows([dbRows[0]], names, SURFACES.booster), /ob-boost-show/)
  assert.doesNotMatch(boostRows([dbRows[0]], names, SURFACES.show), /ob-boost-show/)
  assert.doesNotMatch(boostRows([dbRows[0]], names, SURFACES.episode), /ob-boost-show/)
})

check('the episode chip is suppressed on /episode, where it would repeat the h1', () => {
  assert.doesNotMatch(boostRows([dbRows[0]], names, SURFACES.episode), /ob-boost-ep/)
})

check('the episode chip carries the title alone, never an episode number', () => {
  // ⚠️ THE GUARD ON A DELIBERATE REMOVAL, the same job the inline-image
  // assertion in test-episode-card.mjs does. The chip read "Ep. 42 · Title"
  // until 2026-08-24 and was dropped everywhere on Reed's call: publishers
  // already put the number in the title, so the site printed it twice and the
  // duplicate half was ours. `e_num` is 42 on this fixture and is still carried
  // through the record shape, so re-adding the prefix is a one-line change that
  // looks like an improvement — which is exactly why this asserts it stayed out.
  for (const surface of ['show', 'booster']) {
    const html = boostRows([dbRows[0]], names, SURFACES[surface])
    assert.match(html, /ob-boost-ep/, `${surface} still renders the chip`)
    assert.doesNotMatch(html, /Ep\. ?42|Track ?42|\b42 ?·/, `${surface} printed the episode number`)
  }
})

// ── The "via <app>" chip ────────────────────────────────────────────────────

check('the chip names the app that PUBLISHED the note', () => {
  const html = boostRows([dbRows[0]], names, SURFACES.show)
  assert.match(html, /<span class="ob-boost-via">via Fountain<\/span>/)
  // Beside the sats, inside the meta row — not a line of its own under it.
  assert.match(html, /ob-boost-sats[\s\S]{0,200}ob-boost-via/)
})

check('⚠️ a relayed boost names the publisher, never the origin app', () => {
  // Reed's call, 2026-08-24. The bot published this note and the booster
  // credited on the same card IS the bot, so "via Castamatic" beside a bot's
  // name and face would be two different claims in one row. The origin app is
  // still in the record and still nested under the bot on /api/v1/clients.
  const html = boostRows([dbRows[2]], names, SURFACES.show)
  assert.match(html, /via ChadF Boost Bot/)
  assert.doesNotMatch(html, /Castamatic/i, 'client_via reached the card')
})

check('an unattributable boost gets no chip rather than a guess', () => {
  const html = boostRows([dbRows[1]], names, SURFACES.show)
  assert.doesNotMatch(html, /ob-boost-via/)
  assert.doesNotMatch(html, /Unattributed/i)
  // And the row still renders — the chip is additive, never a gate.
  assert.match(html, /data-boost-note/)
})

check('an unknown slug renders as itself, so a new app is a missing label', () => {
  const row = { ...dbRows[0], client_id: 'some-new-app' }
  assert.match(boostRows([row], names, SURFACES.show), /via some-new-app/)
})

check('the slug is escaped, being a value out of the database', () => {
  const row = { ...dbRows[0], client_id: '<img src=x onerror=alert(1)>' }
  const html = boostRows([row], names, SURFACES.show)
  assert.doesNotMatch(html, /<img src=x/)
  assert.match(html, /&lt;img src=x/)
})

check('/booster does not link a row back to the page it is on', () => {
  const html = boostRows([dbRows[0]], names, SURFACES.booster)
  assert.doesNotMatch(html, /href="\/booster\//)
  assert.match(html, /<span class="author-name">/)
})

check('a booster with no npub still links, on their pubkey', () => {
  assert.match(boostRows([dbRows[1]], names, SURFACES.show), new RegExp(`href="/booster/${HEX_B}"`))
})

// ── Verbs, as inert hooks ───────────────────────────────────────────────────

check('every row is a [data-boost-note] carrying the projection contract', () => {
  const html = boostRows(dbRows, names, SURFACES.show)
  assert.equal((html.match(/data-boost-note/g) || []).length, 3)
  assert.match(html, new RegExp(`data-event-id="${'a'.repeat(64)}" data-pubkey="${HEX_A}" data-ts="1700100000"`))
  // buildActionBar appends the ⋮ into .note-author itself, so that class is
  // load-bearing rather than decorative.
  assert.equal((html.match(/class="note-author"/g) || []).length, 3)
})

check('the message is NOT duplicated into a data attribute', () => {
  assert.doesNotMatch(boostRows([dbRows[0]], names, SURFACES.show), /data-(msg|message|content)=/)
})

// ── Escaping ────────────────────────────────────────────────────────────────

check('a hostile display name cannot reach markup', () => {
  const html = boostRows([dbRows[0]], names, SURFACES.show)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /title="Boosts by Alice &lt;script&gt;"/)
})

check('a javascript: avatar is dropped for the site placeholder', () => {
  const html = boostRows([dbRows[2]], names, SURFACES.show)
  assert.doesNotMatch(html, /javascript:/)
  assert.match(html, /src="\/assets\/avatar-fallback\.svg"/)
  // …and the row is marked so the Primal backfill knows to try for a real one.
  assert.match(html, /data-missing="pic"/)
})

// ── Range and sort ──────────────────────────────────────────────────────────

check('sats sorts by size, then by recency', () => {
  const order = sortBoostRows(dbRows, 'sats').map((r) => r.sats)
  assert.deepEqual(order, [10_000, 210, 0])
})

check('undated episodes sink under the episode sort rather than floating', () => {
  const order = sortBoostRows(dbRows, 'episode').map((r) => r.event_id[0])
  assert.equal(order[0], 'a', 'the only dated row should lead')
  // Two undated rows compare by boost time, and must not produce NaN.
  assert.deepEqual(order.slice(1), ['d', 'c'])
})

check('an unknown sort key falls back to newest-first rather than throwing', () => {
  assert.deepEqual(sortBoostRows(dbRows, 'nonsense').map((r) => r.created_at),
    [1_700_100_000, 1_695_000_000, 1_690_000_000])
})

check('sorting never mutates the caller’s array', () => {
  const before = dbRows.map((r) => r.event_id)
  sortBoostRows(dbRows, 'sats')
  assert.deepEqual(dbRows.map((r) => r.event_id), before)
})

check('the range filters on when the boost was SENT, not when the episode aired', () => {
  // dbRows[0] aired at 1_700_000_000 and was boosted at 1_700_100_000. A cutoff
  // between the two must keep it: the axis is the boost.
  const kept = filterBoostRows(dbRows, 1_700_050_000)
  assert.deepEqual(kept.map((r) => r.event_id[0]), ['a'])
  assert.equal(filterBoostRows(dbRows, null).length, 3, 'a null cutoff is unbounded')
})

// The show-filter button's label tests went with the Shows rollup on
// 2026-11-07; the By show menu on #boosts carries the show's own title.


check('the show filter is an equality on the guid, never on the title', () => {
  assert.deepEqual(filterBoostShow(dbRows, 'show-guid-1').map((r) => r.event_id[0]), ['a'])
  assert.deepEqual(filterBoostShow(dbRows, 'show-guid-2').map((r) => r.event_id[0]), ['d'])
  // The title is not a handle: 33% of shows in the index have none, and titles
  // are not unique in any case.
  assert.deepEqual(filterBoostShow(dbRows, 'Another Show'), [])
})

check('a boost with no show guid belongs to no picked show', () => {
  // dbRows[1] carries a null podcast_guid — ~2% of records do. Filing it under
  // whichever show was picked would be a claim the data cannot support.
  assert.equal(filterBoostShow(dbRows, 'show-guid-1').some((r) => r.podcast_guid == null), false)
  assert.equal(filterBoostShow(dbRows, 'show-guid-2').some((r) => r.podcast_guid == null), false)
})

check('a null show is every show, which is where the other two pages live', () => {
  assert.equal(filterBoostShow(dbRows, null).length, 3)
  assert.equal(filterBoostShow(dbRows, ''), dbRows, 'and costs no copy')
})

check('the three filters compose, narrowest scope outward', () => {
  // One show, then a window that keeps it, then a term its message carries.
  const chain = (guid, cutoff, q) =>
    searchBoostRows(filterBoostRows(filterBoostShow(dbRows, guid), cutoff), q)
  assert.deepEqual(chain('show-guid-1', null, 'great').map((r) => r.event_id[0]), ['a'])
  assert.deepEqual(chain('show-guid-1', 1_700_050_000, 'great').map((r) => r.event_id[0]), ['a'])
  // The same term against the other show finds nothing: the show filter wins.
  assert.deepEqual(chain('show-guid-2', null, 'great'), [])
})

check('search matches the message, and every term of it, in any order', () => {
  const hits = (q) => searchBoostRows(dbRows, q).map((r) => r.event_id[0])
  assert.deepEqual(hits('great'), ['a'], 'case-insensitive')
  assert.deepEqual(hits('GREAT one'), ['a'], 'terms are ANDed, in any order')
  assert.deepEqual(hits('one great'), ['a'])
  assert.deepEqual(hits('great missing'), [], 'every term has to appear')
  assert.deepEqual(hits('nice'), ['d'])
})

check('search is a substring match, which is the point of not using FTS5', () => {
  // FTS5 matches whole tokens with a prefix wildcard, so it would find "thing"
  // from "thin" but never from "hing". A boost message is short prose someone
  // wants to grep.
  assert.deepEqual(searchBoostRows(dbRows, 'hing').map((r) => r.event_id[0]), ['a'])
})

check('search never matches a row that has no message', () => {
  // dbRows[1] carries none, and ~84% of indexed boosts are like it.
  assert.equal(searchBoostRows(dbRows, 'c').some((r) => r.message == null), false)
})

check('search matches the message only, never the show or episode title', () => {
  // "A Track" is dbRows[2]'s episode title and "Another Show" its show; neither
  // may make it a hit, or a query naming the page's own subject returns
  // everything.
  assert.deepEqual(searchBoostRows(dbRows, 'track'), [])
  assert.deepEqual(searchBoostRows(dbRows, 'another show'), [])
})

check('/booster widens the search to the show and episode titles by naming the fields (2026-11-07)', () => {
  const WIDE = ['message', 'p_title', 'e_title']
  const hits = (q) => searchBoostRows(dbRows, q, WIDE).map((r) => r.event_id[0])
  assert.deepEqual(hits('track'), ['d'], 'the episode title')
  assert.deepEqual(hits('another show'), ['d'], 'the show title, both terms')
  assert.deepEqual(hits('great'), ['a'], 'the message still')
  // Every term must land somewhere, not all in one field.
  assert.deepEqual(hits('another track'), ['d'])
  assert.deepEqual(hits('another missing'), [])
  assert.deepEqual(searchBoostRows(dbRows, 'track', ['message']), [], 'the default is the message alone')
  // The page passes exactly those fields and nothing on /show or /episode does.
  const page = readFileSync(new URL('../assets/js/booster-page.js', import.meta.url), 'utf8')
  assert.ok(page.includes("searchFields: ['message', 'p_title', 'e_title']") && page.includes('showMenu: true'))
  for (const f of ['show-page.js', 'episode-page.js', 'artist-page.js']) {
    const src = readFileSync(new URL('../assets/js/' + f, import.meta.url), 'utf8')
    assert.ok(!src.includes('searchFields') && !src.includes('showMenu'), f)
  }
})

check('an empty or whitespace query is not a filter', () => {
  assert.equal(searchBoostRows(dbRows, '').length, 3)
  assert.equal(searchBoostRows(dbRows, '   ').length, 3)
  assert.equal(searchBoostRows(dbRows, null).length, 3)
})

check('every sort key in the menu has a comparator', () => {
  for (const key of ['recent', 'episode', 'sats']) {
    assert.equal(typeof BOOST_SORTERS[key], 'function', `${key} has no comparator`)
  }
})

// ── The section, and what the client adopts it through ──────────────────────

check('the section ships the slots boost-section.js contracts on', () => {
  const html = renderBoosts(dbRows, names, {
    heading: 'Show Boosts', sub: 'Every boost.', noun: 'episode',
    total: 1404, state: { page: 24 },
  })
  assert.match(html, /id="boosts" data-boost-section/)
  assert.match(html, /data-bs-controls hidden/)
  assert.match(html, /data-bs-list/)
  assert.match(html, /data-bs-more/)
  // The band, the list and the load-more are one panel; see .bs-shell.
  const shell = html.slice(html.indexOf('<div class="bs-shell">'))
  for (const slot of ['data-bs-controls', 'data-bs-list', 'data-bs-more']) {
    assert.ok(shell.includes(slot), `${slot} must live inside the shell`)
  }
  const state = JSON.parse(html.match(/data-boost-state>(.*?)<\/script>/s)[1])
  assert.equal(state.count, 3)
  assert.equal(state.total, 1404)
  assert.equal(state.page, 24)
  assert.equal(state.sort, 'recent')
  assert.equal(state.range, 'all')
})

check('the row variant travels in the state, so a repaint cannot diverge', () => {
  const html = renderBoosts(dbRows, names, {
    heading: 'Episode Boosts', sub: 'Every boost.', noun: 'episode',
    showTarget: false, state: { page: 500 },
  })
  const state = JSON.parse(html.match(/data-boost-state>(.*?)<\/script>/s)[1])
  assert.deepEqual(state.row, {
    noun: 'episode', showTarget: false, linkBooster: true, showShow: false,
  })
  // And the variant in the state is the one the rows were actually rendered with.
  assert.equal(html.includes(boostRows(dbRows, names, state.row)), true)
})

check('the control band is withheld below CONTROLS_MIN', () => {
  const one = renderBoosts(dbRows.slice(0, 1), names, {
    heading: 'Episode Boosts', sub: 'Every boost.', noun: 'episode',
  })
  assert.doesNotMatch(one, /data-bs-controls/, 'a one-row list has nothing to range over')
  assert.match(one, /data-bs-list/, 'the list itself is a fact and ships regardless')
  const three = renderBoosts(dbRows, names, {
    heading: 'Episode Boosts', sub: 'Every boost.', noun: 'episode',
  })
  assert.equal(dbRows.length, CONTROLS_MIN)
  assert.match(three, /data-bs-controls/)
})

check('a stale total that undercounts cannot print "showing 24 of 19"', () => {
  const html = renderBoosts(dbRows, names, {
    heading: 'Show Boosts', sub: 'Every boost.', noun: 'episode', total: 1,
  })
  const state = JSON.parse(html.match(/data-boost-state>(.*?)<\/script>/s)[1])
  assert.equal(state.total, 3)
})

check('a section with no rows renders nothing at all', () => {
  assert.equal(renderBoosts([], names, {
    heading: 'Show Boosts', sub: 'Every boost.', noun: 'episode',
  }), '')
})

check('a </script> inside the state cannot close the element early', () => {
  const html = renderBoosts(dbRows, names, {
    heading: 'Show Boosts', sub: 'x', noun: '</script><img src=x>',
  })
  const body = html.match(/data-boost-state>(.*?)<\/script>/s)[1]
  assert.doesNotMatch(body, /<\/script>/)
  assert.match(body, /\\u003c\/script>/)
})

// ── The quoted receipt is not shown (2026-10-29) ───────────────────────────
// Most boost notes end in `nostr:nevent1…`, the zap receipt the note quotes
// so Fountain draws the figure. Reed: meaningless to a reader. Every card
// drops note references; people stay chips; a receipt-only message gets no
// body at all.
const NEVENT = 'nostr:nevent1qvzqqqpxqupzpwrxeemtukuzv62esqjgxg4cmaxrs9sgl7j6tdrufuaturv0wea9qqsgp2l6kd4fkme2vmdt82ak2use8rjulx99q74hs4wm4gj92d3e8sq3w7lvk'

check('a trailing receipt reference comes off the rendered message', () => {
  const out = renderMessage('Great tune\n\n' + NEVENT, names)
  assert.equal(out, 'Great tune')
})

check('a reference anywhere comes off, people stay chips, URLs stay links', () => {
  const out = renderMessage(NEVENT + ' see https://example.com/x and hi nostr:' + NPUB_A + ' ' + NEVENT, names)
  assert.doesNotMatch(out, /nevent1/)
  assert.match(out, /^see <a href="https:\/\/example\.com\/x"/)
  assert.match(out, /class="nostr-mention"[^>]*>@Alice</)
  const note1 = renderMessage('x nostr:note1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq y', names)
  assert.equal(note1, 'x y')
})

check('a message with no reference renders byte for byte as before', () => {
  const msg = 'top\n\nbottom  '
  assert.equal(renderMessage(msg, names), renderMessage(msg, names))
  assert.equal(stripNoteRefs(msg), msg)
})

check('a receipt-only message renders empty and the row emits no body', () => {
  assert.equal(renderMessage('\n' + NEVENT, names), '')
  const row = { ...dbRows[2], event_id: 'e'.repeat(64), message: NEVENT }
  const html = boostRows([row], names, SURFACES.show)
  assert.doesNotMatch(html, /note-body/)
  assert.doesNotMatch(html, /nevent1/)
  const withText = boostRows([{ ...row, message: 'hi ' + NEVENT }], names, SURFACES.show)
  assert.match(withText, /<div class="note-body">hi<\/div>/)
})

check('our own note template reads down to the message, the GIF and the From line', () => {
  const banner = 'https://i.nostr.build/iQ4vHJ88xTrGZ36eey9lWJ.png'
  // DuhLaurien's show-level boost, 2026-11-24: no episode, a receipt quote
  const duh = `${banner}\n⚡Just boosted 420 sats 📱 via onlyboosts.social\n💬 "Yay, another V4V music show!"\n\n🎙️ The OnlyBoosts Social Hour\nnostr:nevent1qvzqqqpxqupzqw585xwgq82hzydsjp2kjgja9vst88g4flynhm663u5xp3qfhpxeqyxhwumn8ghj7mn0wvhxcmmvqy2hwumn8ghj7un9d3shjtnyd968gmewwp6kyqg4waehxw309aex2mrp0yhx6mmnw3ezuur4vgqzpahhan457f7n05hrul3q4aa94jtjswn9m0l7zt6e8tstxnzc774tkkqd2r`
  assert.equal(tidyBoostMessage(duh), 'Yay, another V4V music show!')
  // every optional line at once, Local Bitcoiners' header, a two-line message
  const full = '⚡Just boosted 1,234 sats 📱 via localbitcoiners.com\n⚠️ 4 of 5 splits paid\n👤 From Bob\n💬 "line one\nline two"\nhttps://media.tenor.com/x.gif\n\n🎙️ Show • Ep\n🎵 Song - Artist\nhttps://www.boostmebitch.com/?podcast=1'
  assert.equal(tidyBoostMessage(full), '👤 From Bob\nline one\nline two\nhttps://media.tenor.com/x.gif')
  // no message: nothing left, so the card emits no body
  assert.equal(tidyBoostMessage('⚡Just boosted 5 sats 📱 via onlyboosts.social\n\n🎙️ A Show • Ep'), '')
  // OnlyBoosts Radio's note, as the app sent it 2026-12-14 (442d62cd…), then
  // with a message, and with the episode link and an artist line under it
  const radio = 'https://onlyboosts.social/assets/note-banner-boost-2026-12.png\n⚡Just boosted 333 sats 📱 via OnlyBoosts Radio\n\n🎙️ signal • signal'
  assert.equal(tidyBoostMessage(radio), '')
  const radioMsg = radio.replace('\n\n🎙️', '\n💬 "great track"\n\n🎙️')
  assert.equal(tidyBoostMessage(radioMsg), 'great track')
  assert.equal(tidyBoostMessage(radioMsg + '\n🎵 signal - shy kids\nhttps://onlyboosts.social/episode/2572fc08-f5cd-4eff-8846-5b6f38c71e0d'), 'great track')
  // the boost bot's note for a boost sent from another app names that app
  // (2026-12-23), and its no-figure header
  assert.equal(tidyBoostMessage('⚡Just boosted 420 sats 📱 via Pod Monster\n👤 From Adam\n💬 "Praise be to Chad 🙌"\n🎙️ The OnlyBoosts Social Hour • Ep. 003'), '👤 From Adam\nPraise be to Chad 🙌')
  assert.equal(tidyBoostMessage('⚡Boosted via Fountain\n💬 "hi"\n\n🎙️ Show • Ep'), 'hi')
  // not our template, to the line: left exactly as it was
  for (const other of [
    '⚡Just boosted 5 sats 📱 via onlyboosts.social\n💬 "no show line"',
    '⚡Just boosted five sats 📱 via fountain.fm\n💬 "x"\n\n🎙️ Show',
  ]) assert.equal(tidyBoostMessage(other), other)
})

check('a bot-signed note keeps who it came from (Reed, 2027-01-01)', () => {
  // the two lists are one list
  assert.deepEqual([...BOT_SIGNERS].sort(), [...PUBLISHERS].sort())
  const RELAY_BOT = 'f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb'
  const BOOSTR = 'adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649'
  const BMB_SITE = '3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408'
  const CANDR = '978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36'
  const PERSON = 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788'
  // the libre relay bot's note, 4683915a… (2026-12-31)
  const relay = '⚡ 333 sats from Salty Crayon via PodcastGuru\n\n🎵 Hitched Carriages\n\n🎧 The Shapeshifter\n\n🎶 The Shapeshifter\n\n💬 good one!\n\n#V4V\nhttps://v4vmusic.com'
  assert.equal(tidyBoostMessage(relay, RELAY_BOT), '👤 From Salty Crayon\ngood one!')
  assert.equal(tidyBoostMessage(relay), 'good one!')
  assert.equal(tidyBoostMessage(relay.replace('\n\n💬 good one!', ''), RELAY_BOT), '👤 From Salty Crayon')
  // Boostr_Bot's card
  const card = '⚡ Boost ⚡\n\nproof of value\n\ndaomah boosted 1000 sats → Chad and Reeds Podcast\n📻 020. enjoy the ride'
  assert.equal(tidyBoostMessage(card, BOOSTR), '👤 From daomah\nproof of value')
  // a person's own note names them on the card already
  assert.equal(tidyBoostMessage(card, PERSON), 'proof of value')
  // a signed-out placeholder is kept as written (Reed, 2027-01-01)
  const anon = '⚡ Boost ⚡\n\nSent\n\nboostmebitch.com user boosted 100 sats to Chad and Reeds Podcast via BoostMeBitch'
  assert.equal(tidyBoostMessage(anon, BMB_SITE), '👤 From boostmebitch.com user\nSent')
  // candr's Helipad line, with and without the episode
  assert.equal(tidyBoostMessage('⚡ [Chad and Reeds Podcast] [020. enjoy the ride] daomah boosted 2100 sats saying "lets go" via Hopp', CANDR), '👤 From daomah\nlets go')
  assert.equal(tidyBoostMessage('⚡ [Chad and Reeds Podcast] daomah boosted 2100 sats saying "lets go" via Hopp', CANDR), '👤 From daomah\nlets go')
  // a message that already names them still gets the line (Reed, 2027-01-01)
  const msp = '⚡ Boost ⚡\n\nAuto boost from Bob 🤖 for "Song" by Artist sent from OnlyBoosts Radio\n\nBob 🤖 boosted 33 sats → EP\n📻 Song'
  assert.equal(tidyBoostMessage(msp, 'ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e'), '👤 From Bob 🤖\nAuto boost from Bob 🤖 for "Song" by Artist sent from OnlyBoosts Radio')
  // and it reaches the card
  assert.match(renderMessage(relay, new Map(), RELAY_BOT), /👤 From Salty Crayon/)
})

check('other apps\' templates read down to the message (2026-12-23, real notes)', () => {
  const NPUB = 'nostr:npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7'
  const NEV = 'nostr:nevent1qvzqqqpxqupzpuz3e6m8cqwktekkz68ehdxhvg3vg3gws46heyunrtftcvtvhswtqythwumn8ghj7un9d3shjtnxda6kuarpd9hzuendqyxhwumn8ghj7mn0wvhxcmmvqy8hwumn8ghj7mn0wd68ytnddaksqgr93knn0nu8ylp2manyy2xvm2gna8nrqzwlcp4g0q9rzn20fwnxjqp2wx0z'
  const cases = [
    // BoostMeBuddy: header, summary, a scheme-less link, the podcasters tagged
    ['⚡ Boost ⚡\n\nHaha. Very fun song\n\nPermanerd 🌱 💻 boosted 210 sats to It\'s Christmastime Again! LIVE on Homegrown Hits by Lavish from 017. Poverty Buttons of Chad and Reeds Podcast via BoostMeBuddy\n\nwww.boostmebuddy.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53&episode=7140a3ca-8d28-43f3-8255-016e1e8e2a85\n\n' + NPUB + '\n' + NPUB, 'Haha. Very fun song'],
    // Boost Me Bitch, a mention inside the message kept
    ['⚡ Boost ⚡\n\nRespect for ' + NPUB + ' . Essential #40hpw\n\nrev boosted 420 sats to 137. Mining the Dip from POD256 via BoostMeBitch\n\nwww.boostmebitch.com/?podcast=c0be02f5-0e88-59a3-84cb-b76041a83264&episode=da88a51c', 'Respect for ' + NPUB + ' . Essential #40hpw'],
    // a GIF stays, the share card goes
    ['⚡ Boost ⚡\n\nhttps://gifs.nostr.build/36620fc6.gif\n\nChadF and 33 others boosted 100 sats to Pour Over by The Doerfels from I hate christmas music via BoostMeBuddy\n\n🎧 Heard on I hate christmas music by ' + NPUB + '\n\nwww.boostmebuddy.com/?playlist=15d51822\n\nhttps://www.boostmebuddy.com/api/og/boost.png?art=x', 'https://gifs.nostr.build/36620fc6.gif'],
    // v4vmusic.com: the auto-boost line is the message, kept
    ['⚡ Boost ⚡\n\nAuto boost from Lady Ex for "Y Tú" by Middle Season sent from v4vmusic.com\n\nLady Ex boosted 77 sats → EP Reflexiones\n📻 Y Tú\n🎧 Find it on V4V Music\nhttps://v4vmusic.com', 'Auto boost from Lady Ex for "Y Tú" by Middle Season sent from v4vmusic.com'],
    // Boostr: the 👥 line
    ['⚡ Boost ⚡\n\nKeep on Doerfeling.\n\nMike boosted 7777 sats → Into The Doerfel-Verse\n📻 DV livestream EP84\n\n👥 ' + NPUB, 'Keep on Doerfeling.'],
    ['⚡ Boost ⚡\n\nBoosted 100 sats → YATA - You Are The Algorithm\n📻 Episode 23\n\n👥 ' + NPUB + ' ' + NPUB, ''],
    // Local Bitcoiners' site and You Are The Algorithm's
    ['Just boosted ⚡ 420 sats to ' + NPUB + ' for Ep. 15\n\n"Privacy is Sovereignty | Ep. 015"\n\nBoost episode 15 every week with us! #freesamourai!\n\nhttps://localbitcoiners.com', 'Boost episode 15 every week with us! #freesamourai!'],
    ['Just boosted ⚡ 100 sats to ' + NPUB + ' for Ep. 40\n\n"ATL BitLab | Ep. 040"\n🎵 Bitcoin Money\n\nhttps://gifs.nostr.build/defa65a0.gif\n\nhttps://localbitcoiners.com', 'https://gifs.nostr.build/defa65a0.gif'],
    // its donation note has no title line, so a message wholly in quotes stays
    ['Just boosted ⚡ 21 sats to ' + NPUB + '\n\n"Keep it up!"\n\nhttps://localbitcoiners.com', '"Keep it up!"'],
    // their boost bots: the 👤 line names the booster and stays
    ['https://i.nostr.build/a6G5FkkfTlSyfJ7z.png\n⚡ New boost on Local Bitcoiners!\n💰 506 sats 📱 via OnlyBoosts\n👤 Odie the GWJW\n💬 I\'m doing my part! 🫡\n🎙️ Privacy is Sovereignty | Ep. 015\n🔗 https://localbitcoiners.com/ep015\n\n#LocalBitcoiners', '👤 Odie the GWJW\nI\'m doing my part! 🫡'],
    // the libre relay bot, under its receipt reference
    ['⚡ 1333 sats from HeyCitizen++ via Rainbrook\n\n🎵 167th Edition\n\n💬 Going to the airport!\n\n#V4V\nhttps://v4vmusic.com\n\n' + NEV, 'Going to the airport!'],
    ['⚡ 4000 sats from Salty Crayon via PodcastGuru\n🎵 Year 1\n🎧 Small World\n🎶 Denver\n💬 Congratulations!\n#V4V\nhttps://v4vmusic.com', 'Congratulations!'],
    // StableKraft, Bullish Boosts, Chad and Reeds' Helipad bot
    ['⚡ 21 sats • "Flood Gates" by Justin Lantrip\n\n' + NPUB + '\n\nhttps://stablekraft.app/album/7b6bc244', ''],
    ['⚡ Boosted 500 sats to "#24 Beautiful Community" — YATA\n"Happy 50th Perma!"', '"Happy 50th Perma!"'],
    ['⚡ [Chad and Reeds Podcast] [016. vibing it into the site] ChadF boosted 100 sats saying "Test" via Helipad', 'Test'],
    ['⚡ [Chad and Reeds Podcast] [016. vibing it into the site] ChadF boosted 333 sats via Castamatic', ''],
  ]
  for (const [raw, want] of cases) assert.equal(tidyBoostMessage(raw), want, raw.slice(0, 60))
  // A message that only SAYS it, with no family's first line, is left alone.
  for (const plain of [
    'I boosted 100 sats to my favourite show via Fountain and loved it',
    'Just boosted ⚡ the show, great stuff',
    'Fun pod\nhttps://smallgroupscoop.com/newsletter/issue-8/',
  ]) assert.equal(tidyBoostMessage(plain), plain)
  // The header alone, or with words and no summary, loses only itself.
  assert.equal(tidyBoostMessage('⚡ Boost ⚡'), '')
  assert.equal(tidyBoostMessage('⚡ Boost ⚡\n\nGreat show'), 'Great show')
  // A line after a summary that is none of the template's own stays, even
  // one that talks about boosting (only a whole summary line is the summary).
  assert.equal(tidyBoostMessage('⚡ Boost ⚡\nhi\nX boosted 5 sats to Ep from Show via App\nP.S. more words'), 'hi\nP.S. more words')
  assert.equal(tidyBoostMessage('⚡ Boost ⚡\nX boosted 5 sats to Ep from Show via App\nP.S. I boosted 10 sats last week'), 'P.S. I boosted 10 sats last week')
  // A scheme-less listen link alone on its line goes in any message.
  assert.equal(tidyBoostMessage('Great ep\nwww.boostmebitch.com/?podcast=c0be02f5&episode=1'), 'Great ep')
})

check('a repost looks up its note on the relays that hold boost notes', () => {
  // 2026-11-26: the pool alone missed a Fountain boost, and the repost went
  // out with nothing attached. The lookup names its relays; Fountain's first.
  const src = readFileSync(new URL('../assets/js/boost-actions.js', import.meta.url), 'utf8')
  assert.match(src, /const REPOST_LOOKUP_RELAYS = \[\s*'wss:\/\/relay\.fountain\.fm',/)
  // Through the widget's read method since 2026-12-10 (no NDK on the global);
  // the widget adds the pool's own relays to the ones named here.
  assert.match(src, /window\.LBLogin\.fetchEvents\(\{ ids: \[ev\.id\] \}, \{ relays: REPOST_LOOKUP_RELAYS, timeoutMs: 6000 \}\)/)
  const widget = readFileSync(new URL('../login-widget/src/index.jsx', import.meta.url), 'utf8')
  assert.match(widget, /for \(const url of ndk\?\.pool\?\.relays\?\.keys\(\) \|\| \[\]\) if \(typeof url === 'string' && \/\^wss:\\\/\\\/\/i\.test\(url\)\) set\.add\(url\)/)
})

check('the Boosts page and the episode drawer apply the same strip', () => {
  const feed = readFileSync(new URL('../assets/js/boosts-feed.js', import.meta.url), 'utf8')
  assert.match(feed, /import \{ tidyBoostMessage, splitsPaidOf \} from '\/assets\/js\/nostr-text\.js\?v=/)
  assert.match(feed, /const msgText = tidyBoostMessage\(b\.msg, b\.booster\?\.pk\)\s*\n\s*if \(msgText\) \{/)
  // and the Boosts page's tokenizer gives a URL the edge's two treatments
  const thread = readFileSync(new URL('../assets/js/boosts-thread.js', import.meta.url), 'utf8')
  assert.match(thread, /import \{ isImageUrl, linkLabel \} from '\/assets\/js\/nostr-text\.js\?v=/)
  assert.match(thread, /if \(isImageUrl\(url\)\) \{\s*\n\s*a\.className = 'msg-media'/)
  assert.match(thread, /a\.textContent = linkLabel\(url\)/)
  assert.match(feed, /parseSegments\(msgText\)/)
  assert.doesNotMatch(feed, /parseSegments\(b\.msg\)/)
  const card = readFileSync(new URL('../assets/js/episode-card.js', import.meta.url), 'utf8')
  assert.match(card, /const msgHtml = renderMessage\(\(b\.message \|\| ''\)\.trim\(\), names, b\.booster_pubkey\)\s*\n\s*const msgEl = msgHtml \?/)
})

console.log(`\n${passed} assertions passed.`)
