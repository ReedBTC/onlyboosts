/**
 * The Ranks line on the chart pages' cards (Reed, 2026-12-23).
 *
 * Run: node scripts/test-chart-ranks.mjs
 *
 * Reed: on the full charts, show "number 1 in sats, number 2 in boosts,
 * number 5 in boosters" for the time period picked, as the homepage tiles
 * already do. The Chart sort computes the three places per row (the record's
 * `chart`); every list card (shows and albums, episodes and songs, artists,
 * playlists) now prints them under its figures. What this holds:
 *
 *   - rail-tile.js: `chartOf` keeps only three whole places; `chartRanksHtml`
 *     is the triplet in sats, boosts, boosters order, PLAIN (no figure is a
 *     button: the chart pages wire no explainer), and empty without places;
 *     the homepage's triplet keeps its buttons;
 *   - each card, through its own toCard where it has one, prints the line
 *     under the stats on a Chart record and nothing on any other sort's;
 *   - the episode card prints it only with its figures (never on /booster),
 *     and the Episodes feed carries `chart` off the record;
 *   - the edge's Shows page renders it (a fact, server-side);
 *   - the line's CSS is in feed-cards.css (the chart pages load no
 *     discover.css), positioned for the triplet's hidden spans.
 *
 * Records are shaped as /api/v1 answered them on 2026-12-23 (1m podcasts:
 * Local Bitcoiners #1 overall from #6 in sats, #2 in boosts, #1 in boosters).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { chartOf, chartRanksHtml, rankTripletHtml } from '../assets/js/rail-tile.js'
import { toCard as showToCard, showCardHtml } from '../assets/js/show-card.js'
import { toCard as pubToCard, publisherCardHtml } from '../assets/js/publisher-card.js'
import { toCard as plToCard, playlistCardHtml } from '../assets/js/playlist-card.js'
import { episodeCardHtml, CARD_PARTS } from '../assets/js/episode-card.js'
import { cardsFromPodcasts, renderShowCardPage } from '../functions/_shared/show-cards.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0
function test(label, fn) {
  try { fn(); passed++; console.log(`ok ${label}`) } catch (e) { console.error(`FAIL ${label}`); throw e }
}

const LB = { guid: '9b024349-ccf0-5f69-a609-6b82873eab3c', title: 'Local Bitcoiners', img: '', feed: '', author: '', boosts: 40, sats: 30000, boosters: 25, episodes: 4, latest: 1797900000, rank: 1, tied: false, chart: { score: 9, sats: 6, boosts: 2, boosters: 1 } }
const BY_SATS = { ...LB, rank: undefined, chart: undefined }
const LINE = /<div class="pcast-meta ob-chart-ranks"><span class="ob-stats-label">Ranks:<\/span><span class="rt-trip[^"]*">/
const places = (html) => [...html.matchAll(/title="#(\d+) in (sats|boosts|boosters)"/g)].map((m) => `${m[2]}:${m[1]}`)

console.log('\nrail-tile.js')
test('chartOf keeps three whole places and nothing else', () => {
  assert.deepEqual(chartOf(LB), { sats: 6, boosts: 2, boosters: 1 })
  for (const bad of [{}, { chart: null }, { chart: { sats: 1, boosts: 2 } }, { chart: { sats: 0, boosts: 1, boosters: 1 } }, { chart: { sats: '1', boosts: 1, boosters: 1 } }, null])
    assert.equal(chartOf(bad), null, JSON.stringify(bad))
})
test('chartRanksHtml: sats, boosts, boosters, plain, labelled; empty without places', () => {
  const h = chartRanksHtml({ chart: chartOf(LB) })
  assert.match(h, LINE)
  assert.deepEqual(places(h), ['sats:6', 'boosts:2', 'boosters:1'])
  assert.doesNotMatch(h, /role="button"|tabindex|aria-haspopup|data-fig|data-place/, 'no figure is a button here')
  assert.match(h, /<span class="rt-sr">Rank in sats: <\/span>/)
  assert.equal(chartRanksHtml({}), '')
  assert.equal(chartRanksHtml(null), '')
})
test('the homepage\'s triplet keeps its buttons (its explainer is wired there)', () => {
  assert.match(rankTripletHtml({ chart: chartOf(LB) }), /role="button" tabindex="0" aria-haspopup="dialog" data-fig="sats" data-place="6"/)
})

console.log('\nthe four cards')
function underStats(html, statsClass) {
  const at = html.indexOf('ob-chart-ranks')
  assert.ok(at > 0, 'the line is there')
  assert.ok(html.indexOf(statsClass) < at, 'under the figures')
}
test('shows and albums: the line on a Chart record, none on a sats sort', () => {
  const h = showCardHtml(showToCard(LB), { rank: '1' })
  underStats(h, 'ob-show-stats')
  assert.deepEqual(places(h), ['sats:6', 'boosts:2', 'boosters:1'])
  assert.ok(h.indexOf('ob-chart-ranks') < h.indexOf('ob-show-latest'), 'above the last-boost date')
  assert.doesNotMatch(showCardHtml(showToCard(BY_SATS)), /ob-chart-ranks/)
})
test('artists', () => {
  const rec = { guid: 'p1', title: 'Haleen', img: '', boosts: 9, sats: 9000, boosters: 3, albums: 2, latest: 1797900000, rank: 1, chart: { score: 7, sats: 1, boosts: 1, boosters: 5 } }
  const h = publisherCardHtml(pubToCard(rec), { rank: '1' })
  underStats(h, 'ob-show-stats')
  assert.deepEqual(places(h), ['sats:1', 'boosts:1', 'boosters:5'])
  assert.doesNotMatch(publisherCardHtml(pubToCard({ ...rec, chart: undefined })), /ob-chart-ranks/)
})
test('playlists', () => {
  const rec = { guid: 'pl1', title: 'Mutton, Mead & Music Playlist', img: '', songs: 12, boosts: 5, sats: 2000, boosters: 3, latest: 1797900000, rank: 2, chart: { score: 5, sats: 1, boosts: 2, boosters: 2 } }
  const h = playlistCardHtml(plToCard(rec), { rank: '2' })
  underStats(h, 'ob-show-stats')
  assert.deepEqual(places(h), ['sats:1', 'boosts:2', 'boosters:2'])
  assert.doesNotMatch(playlistCardHtml(plToCard({ ...rec, chart: undefined })), /ob-chart-ranks/)
})
test('episodes and songs: with the figures only, never on /booster', () => {
  const item = {
    guid: 'ep-1', ep: { title: 'Ep. 015', published: 1797000000, image: '' },
    show: { podcast_guid: LB.guid, title: 'Local Bitcoiners' }, boosts: [], distinctBoosters: [],
    latest: 1797900000, totalSats: 30000, totals: { sats: 30000, boosts: 40, boosters: 25 },
    chart: { sats: 3, boosts: 1, boosters: 2 },
  }
  const h = episodeCardHtml(item, { rank: '1' })
  underStats(h, 'pcast-nstats')
  assert.deepEqual(places(h), ['sats:3', 'boosts:1', 'boosters:2'])
  assert.doesNotMatch(episodeCardHtml(item, { parts: { ...CARD_PARTS, stats: false } }), /ob-chart-ranks/, '/booster has no figures and no ranks')
  assert.doesNotMatch(episodeCardHtml({ ...item, chart: undefined }), /ob-chart-ranks/)
})
test('the Episodes feed carries the record\'s places onto its items', () => {
  const src = read('assets/js/feeds-podcasts.js')
  assert.match(src, /import \{ chartOf \} from '\/assets\/js\/rail-tile\.js\?v=/)
  assert.match(src, /const chart = chartOf\(r\)\s*if \(chart\) it\.chart = chart\s*items\.push\(it\)/)
})

console.log('\nthe edge and the stylesheet')
test('the edge\'s Shows page renders the line (a fact, server-side)', () => {
  const html = renderShowCardPage(cardsFromPodcasts([LB, { ...LB, guid: 'x2', title: 'This Week in Bitcoin', rank: 2, chart: { score: 15, sats: 1, boosts: 11, boosters: 3 } }]), { sort: 'chart', range: '1m' })
  assert.equal((html.match(/ob-chart-ranks/g) || []).length, 2)
  assert.deepEqual(places(html), ['sats:6', 'boosts:2', 'boosters:1', 'sats:1', 'boosts:11', 'boosters:3'])
})
test('feed-cards.css styles the line, positioned for the hidden spans', () => {
  const css = read('assets/css/feed-cards.css')
  assert.match(css, /\.ob-chart-ranks \{ position: relative;/)
  assert.match(css, /\.ob-chart-ranks \.rt-sr \{\s*position: absolute;/)
  assert.match(read('charts.html'), /assets\/css\/feed-cards\.css/)
})

console.log(`\n${passed} passed`)
