// Boosting a song from its episode (Part 4 of the time-splits work).
//
// On /episode each song row and the player's now-playing line carry a Boost
// button for that song. It asks /api/value for the <podcast:valueTimeSplit>
// window naming that song, and pays the song's value block at the window's
// percentage and the show's at the rest, in one press; "Boost this Episode"
// pays the episode alone (Reed, 2026-11-25). This pins:
//
//   - the edge's window lookup: half-open, latest start wins, the spec's 100
//     default, 0 or out-of-range is no window, recipients-only windows ignored
//   - the combined split: each block keeps its proportions, the song gets pct
//     of the amount to the sat, no leg of either block is dropped
//   - the boostagram: ts and bLIP-10's remote_* fields, absent when no song
//   - the note: host pair first, song pair last, never a third item; the song
//     only when the caller says a song split landed; the oracle signs it and the
//     ingest files it under the song, as the collector files Boost Me Bitch's
//
//   node scripts/test-song-boost.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { timeSplitAt, readRssValue } from '../functions/api/value.js'
import { combineTimeSplit } from '../assets/js/value-block.js'
import { distributeSats, minBoostSats } from '../login-widget/src/lib/externalBoost.js'
import { buildBoostagram, buildExternalNoteTemplate } from '../login-widget/src/lib/externalBoostagram.js'
import { validateBoostTemplate } from '../functions/api/sign-boost.js'
import { boostRowFromEvent } from '../functions/api/v1/boosts/ingest.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let failed = 0, passed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name) }
  catch (e) { failed++; console.log('  ✗', name, '\n     ', e.message) }
}

const ITEM = `<item><title>Ep</title><guid>host-item</guid>
<podcast:value type="lightning" method="keysend">
  <podcast:valueRecipient name="Host" type="node" address="02aa" split="90"/>
  <podcast:valueRecipient name="Cohost" type="lnaddress" address="co@host.example" split="10"/>
  <podcast:valueTimeSplit startTime="30" duration="100">
    <podcast:remoteItem feedGuid="album-a" itemGuid="song-a" feedUrl="https://music.example/a.xml"/>
  </podcast:valueTimeSplit>
  <podcast:valueTimeSplit startTime="120" duration="60" remotePercentage="95">
    <podcast:remoteItem feedGuid="album-b" itemGuid="song-b"/>
  </podcast:valueTimeSplit>
  <podcast:valueTimeSplit startTime="300" duration="60" remotePercentage="50">
    <podcast:valueRecipient name="Guest" type="node" address="03bb" split="100"/>
  </podcast:valueTimeSplit>
  <podcast:valueTimeSplit startTime="400" duration="60" remotePercentage="0">
    <podcast:remoteItem feedGuid="album-z" itemGuid="song-z"/>
  </podcast:valueTimeSplit>
</podcast:value></item>`

console.log('\nThe window at the press (/api/value?at=):')
await check('a second inside a window names its song, with the feed\'s percentage', () => {
  const w = timeSplitAt(ITEM, 125)
  assert.deepEqual([w.feedGuid, w.itemGuid, w.pct], ['album-b', 'song-b', 95])
})
await check('no remotePercentage is the spec\'s 100', () => assert.equal(timeSplitAt(ITEM, 31).pct, 100))
await check('⚠️ a window is half-open, and an overlap goes to the latest start', () => {
  assert.equal(timeSplitAt(ITEM, 29.9), null)
  assert.equal(timeSplitAt(ITEM, 125).itemGuid, 'song-b')     // inside both 30+100 and 120+60
  assert.equal(timeSplitAt(ITEM, 180), null)
})
await check('⚠️ position zero is not playing, so it is no window', () => assert.equal(timeSplitAt(ITEM, 0), null))
await check('a window of recipients and no song is not a song to pay', () => assert.equal(timeSplitAt(ITEM, 310), null))
await check('a window at 0% sends the song nothing, so it is no window', () => assert.equal(timeSplitAt(ITEM, 410), null))
await check('the feed reader carries the window beside the item\'s own block', () => {
  const r = readRssValue(`<rss><channel><title>S</title>${ITEM}</channel></rss>`, 'host-item', false, 125)
  assert.equal(r.item.recipients.length, 2)
  assert.equal(r.timeSplit.itemGuid, 'song-b')
  assert.equal(readRssValue(`<rss><channel><title>S</title>${ITEM}</channel></rss>`, 'host-item').timeSplit, null)
  // the song filter reaches the window, not the episode's own guid
  assert.equal(readRssValue(`<rss><channel><title>S</title>${ITEM}</channel></rss>`, 'host-item', false, 125, 'song-a').timeSplit.itemGuid, 'song-a')
})
await check('the endpoint only reads `at` as plain seconds', () => {
  const src = readFileSync(join(ROOT, 'functions/api/value.js'), 'utf8')
  assert.match(src, /\/\^\\d\{1,6\}\(\\\.\\d\{1,3\}\)\?\$\/\.test\(atRaw\)/)
})

console.log('\nThe combined split:')
const host = { recipients: [
  { name: 'Host', type: 'node', address: '02aa', splitWeight: 90 },
  { name: 'Cohost', type: 'lnaddress', address: 'co@host.example', splitWeight: 10 },
], totalWeight: 100 }
const song = { recipients: [
  { name: 'Artist', type: 'lnaddress', address: 'artist@x.example', splitWeight: 95 },
  { name: 'Producer', type: 'node', address: '03cc', splitWeight: 4 },
  { name: 'App', type: 'node', address: '03dd', splitWeight: 1 },
], totalWeight: 100 }
await check('⚠️ the song gets its percentage of the boost and the show the rest, to the sat', () => {
  const c = combineTimeSplit(host, song, 99)
  const legs = distributeSats(1000, c.recipients, c.totalWeight)
  const bySide = (g) => legs.filter((l) => l.recipient.group === g).reduce((a, l) => a + l.sats, 0)
  assert.equal(legs.reduce((a, l) => a + l.sats, 0), 1000)
  assert.equal(bySide('track'), 990)
  assert.equal(bySide('host'), 10)
})
await check('each block keeps its own proportions', () => {
  const c = combineTimeSplit(host, song, 50)
  const legs = distributeSats(10000, c.recipients, c.totalWeight)
  const s = Object.fromEntries(legs.map((l) => [l.recipient.name, l.sats]))
  assert.deepEqual([s.Artist, s.Producer, s.App, s.Host, s.Cohost], [4750, 200, 50, 4500, 500])
})
await check('⚠️ no leg of either block is dropped or rewritten; at 100% the show\'s legs pay nothing', () => {
  const c = combineTimeSplit(host, song, 100)
  assert.equal(c.recipients.length, 5)
  for (const r of [...host.recipients, ...song.recipients]) {
    assert.ok(c.recipients.some((x) => x.address === r.address && x.name === r.name && x.type === r.type))
  }
  const legs = distributeSats(777, c.recipients, c.totalWeight)
  assert.equal(legs.filter((l) => l.recipient.group === 'host').reduce((a, l) => a + l.sats, 0), 0)
})
await check('a missing block or an unusable percentage is no combined split', () => {
  assert.equal(combineTimeSplit(host, null, 90), null)
  assert.equal(combineTimeSplit(host, song, 0), null)
  assert.equal(combineTimeSplit(host, song, 101), null)
  assert.equal(combineTimeSplit(null, song, 90), null)
})

console.log('\nEvery split gets at least one sat (Reed, 2026-12-27):')
// The arithmetic before that day, kept here as the reference: floor each
// share, hand the remainder to the largest weights.
function oldDistribute(totalSats, recipients, totalWeight) {
  const legs = recipients.map((r, index) => ({ recipient: r, index, sats: Math.floor((totalSats * r.splitWeight) / totalWeight) }))
  let remainder = totalSats - legs.reduce((a, l) => a + l.sats, 0)
  const byWeight = [...legs].sort((a, b) => b.recipient.splitWeight - a.recipient.splitWeight)
  let i = 0
  while (remainder > 0 && byWeight.length) { byWeight[i % byWeight.length].sats += 1; remainder--; i++ }
  return legs
}
await check('⚠️ Reed\'s case: a boost bot\'s 1% on the show\'s side of a song is paid a sat', () => {
  const botHost = { recipients: [
    { name: 'Host', type: 'lnaddress', address: 'host@x.example', splitWeight: 97 },
    { name: 'Boost bot', type: 'lnaddress', address: 'bot@x.example', splitWeight: 1 },
    { name: 'App', type: 'node', address: '03ee', splitWeight: 2 },
  ], totalWeight: 100 }
  const c = combineTimeSplit(botHost, song, 95)
  const old = Object.fromEntries(oldDistribute(100, c.recipients, c.totalWeight).map((l) => [l.recipient.name, l.sats]))
  assert.equal(old['Boost bot'], 0, 'before: the bot got nothing')
  const legs = distributeSats(100, c.recipients, c.totalWeight)
  const s = Object.fromEntries(legs.map((l) => [l.recipient.name, l.sats]))
  assert.ok(legs.every((l) => l.sats >= 1), JSON.stringify(s))
  assert.equal(legs.reduce((a, l) => a + l.sats, 0), 100)
  assert.equal(s['Boost bot'], 1)
})
let seed = 7
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const cases = []
for (let n = 0; n < 4000; n++) {
  const k = 1 + Math.floor(rnd() * 12)
  const ws = Array.from({ length: k }, () => (rnd() < 0.4 ? Math.round(rnd() * 3 * 100) / 100 + 0.01 : Math.round(rnd() * 100) + 1))
  const W = ws.reduce((a, b) => a + b, 0)
  const total = Math.floor(rnd() * 2000) + 1
  cases.push({ total, recipients: ws.map((w, i) => ({ name: `r${i}`, splitWeight: w })), W })
}
await check('4,000 random splits: the legs sum to the amount, and at or above one sat per split every leg gets one', () => {
  for (const c of cases) {
    const legs = distributeSats(c.total, c.recipients, c.W)
    assert.equal(legs.reduce((a, l) => a + l.sats, 0), c.total, JSON.stringify(c))
    if (c.total >= c.recipients.length) assert.ok(legs.every((l) => l.sats >= 1), JSON.stringify(c))
  }
})
await check('where no share is under a sat, the split is the old arithmetic to the sat; under the leg count it is the old rule', () => {
  let same = 0
  for (const c of cases) {
    const noneUnder = c.recipients.every((r) => c.total * r.splitWeight >= c.W)
    if (!noneUnder && c.total >= c.recipients.length) continue
    assert.deepEqual(distributeSats(c.total, c.recipients, c.W).map((l) => l.sats), oldDistribute(c.total, c.recipients, c.W).map((l) => l.sats), JSON.stringify(c))
    same++
  }
  assert.ok(same > 500, `enough cases reached (${same})`)
})
await check('a split whose share is under a sat gets exactly one, and the rest keep their order by weight', () => {
  for (const c of cases) {
    if (c.total < c.recipients.length) continue
    const legs = distributeSats(c.total, c.recipients, c.W)
    for (const l of legs) if (c.total * l.recipient.splitWeight < c.W) assert.equal(l.sats, 1, JSON.stringify(c))
    const big = [...legs].sort((a, b) => b.recipient.splitWeight - a.recipient.splitWeight)
    for (let i = 1; i < big.length; i++) assert.ok(big[i - 1].sats + 1 >= big[i].sats, `order: ${JSON.stringify(c)}`)
  }
})
await check('a weight-zero split (the show at a 100% song) still pays nothing', () => {
  const c = combineTimeSplit(host, song, 100)
  const legs = distributeSats(50, c.recipients, c.totalWeight)
  assert.ok(legs.filter((l) => l.recipient.group === 'host').every((l) => l.sats === 0))
  assert.ok(legs.filter((l) => l.recipient.group === 'track').every((l) => l.sats >= 1))
})
await check('a split owed nothing is never on the boost window\'s list; a small one is', () => {
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.ok(/setLegs\(recipients\.map\(\(r\) => \(\{ status: r\?\.splitWeight > 0 \? STATUS\.PENDING : STATUS\.SKIPPED \}\)\)\)/.test(modal),
    'the seed marks a weight-zero split SKIPPED')
  assert.ok(/filter\(\(\{ leg \}\) => leg && leg\.status !== STATUS\.SKIPPED\)/.test(modal), 'the list leaves SKIPPED out')
  // The seed's rule, run on the 100% case and on a 99% one.
  const seed = (c) => c.recipients.map((r) => (r?.splitWeight > 0 ? 'pending' : 'skipped'))
  assert.deepEqual(seed(combineTimeSplit(host, song, 100)).filter((s) => s === 'pending').length, song.recipients.length)
  assert.ok(seed(combineTimeSplit(host, song, 99)).every((s) => s === 'pending'))
})
await check('the boost window\'s minimum is the site\'s 21, or one sat per split when a show has more', () => {
  assert.equal(minBoostSats(song.recipients, 21), 21)
  assert.equal(minBoostSats(Array.from({ length: 30 }, () => ({ splitWeight: 1 })), 21), 30)
  assert.equal(minBoostSats([{ splitWeight: 0 }, { splitWeight: 5 }], 21), 21)
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.ok(/const minSats = minBoostSats\(recipients, MIN_SATS\)/.test(modal))
  assert.equal((modal.match(/sats < minSats/g) || []).length, 2, 'the press and the wallet-connected start both check it')
  assert.ok(/min=\{minSats\}/.test(modal))
  assert.ok(!/sats < MIN_SATS/.test(modal), 'no check left on the bare site minimum')
  assert.ok(modal.indexOf('const minSats') < modal.indexOf('minSats)'), 'declared above its first read')
})

console.log('\nThe boostagram:')
await check('a boost during a song carries ts and the song\'s guids on every split', () => {
  const b = buildBoostagram({ legMsats: 1000, totalMsats: 100000, podcastGuid: 'host-feed', itemGuid: 'host-item',
    ts: 125.7, remoteFeedGuid: 'album-b', remoteItemGuid: 'song-b' })
  assert.deepEqual([b.ts, b.guid, b.episode_guid, b.remote_feed_guid, b.remote_item_guid],
    [125, 'host-feed', 'host-item', 'album-b', 'song-b'])
})
await check('without a song or a position it is the boostagram it always was', () => {
  const b = buildBoostagram({ legMsats: 1000, totalMsats: 1000, podcastGuid: 'f', itemGuid: 'i' })
  assert.equal(b.ts, 0)
  assert.ok(!('remote_feed_guid' in b) && !('remote_item_guid' in b))
})

console.log('\nThe note:')
const SONG = { feedGuid: 'album-b', itemGuid: 'song-b', title: 'Song B', artist: 'Artist B', pct: 95 }
const base = { paidSats: 1000, legsPaid: 4, legsTotal: 4, message: 'nice', showTitle: 'Show', episodeTitle: 'Ep',
  podcastGuid: 'host-feed', itemGuid: 'host-item', bmbUrl: 'https://onlyboosts.social/episode/host-item' }
const iTags = (t) => t.tags.filter((x) => x[0] === 'i').map((x) => x[1])
await check('⚠️ the host pair comes first and the song pair last, two items and no more', () => {
  const t = buildExternalNoteTemplate({ ...base, song: SONG })
  assert.deepEqual(iTags(t), ['podcast:guid:host-feed', 'podcast:item:guid:host-item', 'podcast:guid:album-b', 'podcast:item:guid:song-b'])
  assert.equal(iTags(t).filter((v) => v.startsWith('podcast:item:guid:')).length, 2)
})
await check('the note names the song in its text', () =>
  assert.match(buildExternalNoteTemplate({ ...base, song: SONG }).content, /\n🎵 Song B - Artist B\n/))
await check('⚠️ with no song (none playing, or its splits failed) the note is the show\'s alone', () => {
  const t = buildExternalNoteTemplate({ ...base, song: null })
  assert.deepEqual(iTags(t), ['podcast:guid:host-feed', 'podcast:item:guid:host-item'])
  assert.ok(!t.content.includes('🎵'))
})
await check('the amount is the whole boost, in millisats', () =>
  assert.deepEqual(buildExternalNoteTemplate({ ...base, song: SONG }).tags.filter((x) => x[0] === 'amount'), [['amount', '1000000']]))
await check('the oracle signs the song note', () => {
  const out = validateBoostTemplate(buildExternalNoteTemplate({ ...base, song: SONG }), { skewSecs: 600 })
  assert.equal(out.kind, 1)
})
await check('⚠️ the edge ingest files it under the song, as the collector files Boost Me Bitch\'s', () => {
  const t = buildExternalNoteTemplate({ ...base, song: SONG })
  const row = boostRowFromEvent({ ...t, id: 'e'.repeat(64), pubkey: 'a'.repeat(64) })
  assert.deepEqual([row.podcast_guid, row.item_guid, row.sats], ['album-b', 'song-b', 1000])
})

console.log('\nA song boosted on its own: its link names it, the note does not (Reed, 2026-12-28):')
{
  const solo = { ...base, showTitle: 'signal', episodeTitle: 'signal', podcastGuid: 'album-s', itemGuid: 'song-s',
    bmbUrl: 'https://onlyboosts.social/episode/song-s' }
  await check('a music feed\'s song is the boost line, then its own page, and one item pair', () => {
    const t = buildExternalNoteTemplate({ ...solo, artist: 'shy kids' })
    assert.match(t.content, /^⚡Boosted [^\n]+\n\nnice\n\nhttps:\/\/onlyboosts\.social\/episode\/song-s$/)
    assert.ok(!t.content.includes('🎵') && !t.content.includes('🎙️'))
    assert.deepEqual(iTags(t), ['podcast:guid:album-s', 'podcast:item:guid:song-s'])
  })
  await check('⚠️ a song inside an episode keeps its own line (4B, above the episode link); the artist field never adds a second', () => {
    const c = buildExternalNoteTemplate({ ...base, song: SONG, artist: 'Not Used' }).content
    assert.equal((c.match(/🎵/g) || []).length, 1)
    assert.match(c, /🎵 Song B - Artist B/)
  })
  await check('no artist, no track or no title is no line; a line break in either folds', () => {
    assert.ok(!buildExternalNoteTemplate({ ...solo }).content.includes('🎵'))
    assert.ok(!buildExternalNoteTemplate({ ...solo, artist: '  ' }).content.includes('🎵'))
    assert.ok(!buildExternalNoteTemplate({ ...solo, artist: 'shy kids', itemGuid: '' }).content.includes('🎵'))
    assert.ok(!buildExternalNoteTemplate({ ...solo, artist: 'shy kids', episodeTitle: '' }).content.includes('🎵'))
    assert.ok(!buildExternalNoteTemplate({ ...solo, episodeTitle: 'Part\none', artist: 'shy\nkids' }).content.includes('🎵'))
    assert.match(buildExternalNoteTemplate({ ...base, song: { ...SONG, title: 'Song\nB', artist: 'Artist\nB' } }).content, /\n\n🎵 Song B - Artist B\nhttps:/)
  })
  await check('the oracle signs it as built, and the edge ingest files it under the song itself', () => {
    const t = buildExternalNoteTemplate({ ...solo, artist: 'shy kids' })
    assert.equal(validateBoostTemplate(t, { skewSecs: 600 }).content, t.content)
    const row = boostRowFromEvent({ ...t, id: 'e'.repeat(64), pubkey: 'a'.repeat(64) })
    assert.deepEqual([row.podcast_guid, row.item_guid], ['album-s', 'song-s'])
  })
  const read = (f) => readFileSync(join(ROOT, f), 'utf8')
  await check('the modal passes the artist at both note builds, and every surface supplies it for music only', () => {
    assert.equal((read('login-widget/src/components/ExternalBoostModal.jsx').match(/artist: episode\?\.artist \|\| null,/g) || []).length, 2)
    assert.match(read('functions/episode/[guid].js'), /artist: ep\.p_medium === "music" \? \(String\(ep\.p_author \|\| ""\)\.trim\(\) \|\| null\) : null,/)
    assert.match(read('functions/show/[guid].js'), /artist: show\.medium === "music" \? \(String\(show\.author \|\| ""\)\.trim\(\) \|\| null\) : null,/)
    assert.match(read('assets/js/episode-page.js'), /artist: target\?\.artist \|\| '',/)
    assert.match(read('assets/js/show-page.js'), /artist: target\?\.artist \|\| '',/)
    const cards = read('assets/js/episode-card-actions.js')
    assert.match(cards, /\/api\/v1\/podcasts\/\$\{encodeURIComponent\(podcastGuid\)\}\?boosts=0&episodes=0/)
    assert.match(cards, /artist: medium === 'music' && typeof show\.author === 'string' \? show\.author\.trim\(\) : ''/)
    assert.match(cards, /const factsP = guid \? showArtist\(podcastGuid\) : Promise\.resolve\(\{ medium: '', artist: '' \}\)/)
    assert.match(cards, /\.\.\.\(await factsP\.then\(\(\{ medium, artist \}\) => \(\{\n\s*artist,/)
    assert.match(read('functions/api/v1/podcasts/[guid].js'), /const eps = !wantEpisodes \? \{ results: \[\] \} : windowed/)
  })
  await check('the boost screen names its subject: song, episode, album, playlist or show (Reed, 2026-12-16; the playlist 2026-12-19)', () => {
    const modal = read('login-widget/src/components/ExternalBoostModal.jsx')
    assert.match(modal, /const isMusicFeed = episode\?\.medium === 'music'\n/)
    assert.match(modal, /const isPlaylistFeed = \/\^musicl\$\/i\.test\(String\(episode\?\.medium \|\| ''\)\)\n\s*const boostNoun = episode\?\.song \? 'song'\n\s*: episode\?\.itemGuid \? \(\(isMusicFeed \|\| isPlaylistFeed\) \? 'song' : 'episode'\)\n\s*: \(isPlaylistFeed \? 'playlist' : isMusicFeed \? 'album' : 'show'\)/)
    // declared before the copy table reads it (a use-before-declare unmounts the widget)
    assert.ok(modal.indexOf('const boostNoun') < modal.indexOf('const copy = donation'))
    assert.match(modal, /header: `⚡ Boost \$\{boostNoun\}`/)
    assert.match(modal, /: `Boost \$\{boostNoun\}`\}/)
    assert.match(modal, /`This \$\{boostNoun\} doesn't have a Podcasting 2\.0 value block/)
    assert.match(modal, /tagged to this \$\{boostNoun\}\./)
    assert.ok(!/'(?:⚡ )?Boost episode'|This episode doesn't have|tagged to this episode/.test(modal), 'a fixed "episode" is left in the screen')
    // every caller passes the feed's medium
    assert.match(read('functions/episode/[guid].js'), /medium: ep\.p_medium \|\| null,/)
    assert.match(read('functions/show/[guid].js'), /medium: show\.medium \|\| null,/)
    assert.match(read('functions/show/[guid].js'), /data-cs-medium="\$\{htmlEscape\(r\.medium \|\| ""\)\}"/)
    for (const f of ['assets/js/episode-page.js', 'assets/js/show-page.js']) assert.match(read(f), /medium: target\?\.medium \|\| '',/, f)
    assert.match(read('assets/js/show-page.js'), /medium: btn\.getAttribute\('data-cs-medium'\) \|\| '',/)
    assert.match(read('assets/js/show-card-actions.js'), /medium: noun === 'album' \? 'music' : noun === 'playlist' \? 'musicL' : '',/)
    assert.match(read('assets/js/episode-card-actions.js'), /medium: medium \|\| \(noun === 'track' \|\| noun === 'song' \? 'music' : ''\),/)
  })
}

console.log('\nThe /episode buttons:')
await check('⚠️ a song\'s button is answered only by a window naming that song', () => {
  assert.equal(timeSplitAt(ITEM, 125, 'song-b').itemGuid, 'song-b')
  assert.equal(timeSplitAt(ITEM, 125, 'song-a').itemGuid, 'song-a')   // the overlap: the chosen song, not the latest start
  assert.equal(timeSplitAt(ITEM, 31, 'song-b'), null)                // the song is not at that second (a feed edited since)
})
{
  const src = readFileSync(join(ROOT, 'assets/js/episode-page.js'), 'utf8')
  const fn = src.slice(src.indexOf('async function resolveSongBoost'), src.indexOf('async function boostSong'))
  await check('⚠️ a song boost asks the feed for that song and refuses a different one', () => {
    assert.match(fn, /resolveValue\(EPISODE, EPISODE\.itemGuid, \{ at: probe, song: s\.itemGuid \}\)/)
    assert.match(fn, /if \(!ws \|\| ws\.itemGuid !== s\.itemGuid\)/)
    assert.match(fn, /if \(!combined\) return \{ message:/)
  })
  await check('⚠️ "Boost this Episode" pays the episode alone and never reads the player', () => {
    const hero = src.slice(src.indexOf('async function initBoosting'), src.indexOf('initBoosting()\n'))
    assert.match(hero, /const bundle = await resolveValue\(EPISODE, EPISODE\.itemGuid\)\n/)
    assert.ok(!/LBPlayer|song|at:/.test(hero.replace(/\/\/.*$/gm, '')), 'the hero handler mentions the player or a song')
  })
  await check('every song row and the now-playing line carry the song\'s Boost button', () => {
    assert.match(src, /player\.setSongs\(sgs, \{ heart: songHeartNode, boost: songBoostNode \}\)/)
    assert.match(src, /const boost = songBoostNode\(r\.s\)/)
  })
}

console.log(failed ? `\n${passed} passed, ${failed} FAILED.` : `\n${passed} passed.`)
process.exit(failed ? 1 : 0)
