/* One row of a results list: the /search page's groups and its Podcast Index
 * list, in one format (Reed, 2026-12-11).
 *
 * WHY A ROW AND NOT A CARD. The results page used to paint the charts page's
 * cards: figures, a rank badge ("T35"), a drawer of boost notes, a link from
 * each group to its whole chart. Reed, after the Podcast Index list shipped
 * beside them: a search is for finding the thing, and the rank means nothing
 * out of the chart it came from. So a result is the row the show pages' and
 * /booster's drawers already use (`.cs-row`, show-page.css): artwork, the
 * name, one quiet line saying what it is, and the two verbs worth having in a
 * list, Follow or Favorite and Boost. Our results and Podcast Index's look the
 * same; the group they sit in says where they came from.
 *
 * TWO-SIDED: functions/search.js renders the rows at the edge, and nothing
 * here touches the DOM or the clock (fmtDate is pinned to en-US in UTC).
 *
 * A DEAD COVER falls back to `data-art2`, then to the row's glyph
 * (`data-glyph`), wired by search-page.js through detail-page.js#wireArt2;
 * the hosts behind Podcast Index's records do go away (the Coordinator,
 * 2026-12-12: 6 of 211 rows on one search).
 *
 * THE VERBS. The Favorite / Follow button is favorite-button.js's, revealed
 * and handled by favorites-ui.js on every page. The Boost button ships hidden
 * with the attributes the card handlers read off their card
 * (show-card-actions.js#onShowBoost for a show or album,
 * episode-card-actions.js#onBoostClick for an episode or song), on the row
 * itself, so search-page.js hands the row to the same handler a card uses:
 * one money path, not a second. A row whose show is unknown or synthetic
 * carries neither verb (show-link.js#isSyntheticGuid).
 */
import { favoriteButtonHtml } from './favorite-button.js?v=ob-v491'
import { fmtDate } from './boost-list.js?v=ob-v491'
import { episodeBoostLink } from './episode-link.js?v=ob-v491'
import { showPageHref, episodePageHref, publisherPageHref, isSyntheticGuid } from './show-link.js?v=ob-v491'
import { boosterPageHref } from './booster-link.js?v=ob-v491'
import { isSafeUrl } from './nostr-text.js?v=ob-v491'

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const realGuid = (g) => (typeof g === 'string' && g.trim() && !isSyntheticGuid(g) ? g.trim() : null)
const attrs = (o) => Object.entries(o)
  .filter(([, v]) => v != null && v !== '')
  .map(([k, v]) => ` ${k}="${esc(v)}"`).join('')

/**
 * The row. `href` may be null (a row with nowhere to go is still a result).
 * `boost` is { kind: 'show' | 'episode', data: {attr: value} } or null.
 * `nofollow` marks links to pages that are noindex until boosted.
 */
export function resultRowHtml({ href, title, sub = '', sub2 = '', img = null, art2 = null, glyph = '🎙', round = false, nofollow = false, fav = '', boost = null }) {
  const art = isSafeUrl(img) ? img : null
  const second = isSafeUrl(art2) && art2 !== art ? art2 : null
  const cls = `cs-art${round ? ' cs-art--round' : ''}`
  const media = art
    ? `<img class="${cls}" src="${esc(art)}"${second ? ` data-art2="${esc(second)}"` : ''} data-glyph="${glyph}" alt="" width="44" height="44" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="${cls} cs-art--blank" aria-hidden="true">${glyph}</span>`
  const inner = `${media}<span class="cs-main"><span class="cs-title">${esc(title)}</span>${sub ? `<span class="cs-meta">${esc(sub)}</span>` : ''}${sub2 ? `<span class="cs-meta cs-meta--figures">${esc(sub2)}</span>` : ''}</span>`
  const link = href
    ? `<a class="cs-link" href="${esc(href)}"${nofollow ? ' rel="nofollow"' : ''}>${inner}</a>`
    : `<span class="cs-link">${inner}</span>`
  const btn = boost
    ? `<button type="button" class="ob-boost-pill" hidden data-rr-boost="${boost.kind}" aria-label="Boost ${esc(title)}" title="Boost ${esc(title)}">Boost</button>`
    : ''
  return `<li class="cs-row"${boost ? ` data-rr${attrs(boost.data)}` : ''}>${link}${fav}${btn}</li>`
}

/**
 * A show or an album. `s` is { guid, title, img, art2, feed, medium, author }.
 * `pi` marks a Podcast Index result: its link is nofollow, its line names the
 * medium (that list mixes podcasts and albums), and its Boost button is left
 * out when Podcast Index says the feed has no value block (`hasValue === false`;
 * null means Podcast Index did not say, and the click finds out).
 */
export function showRowHtml(s, { pi = false } = {}) {
  const guid = realGuid(s?.guid)
  const music = s?.medium === 'music'
  const noun = music ? 'album' : 'show'
  const sub = pi ? [s.author, music ? 'Album' : 'Podcast'].filter(Boolean).join(' · ') : (s?.author || '')
  const canBoost = !!guid && !(pi && s.hasValue === false)
  return resultRowHtml({
    href: guid ? showPageHref(guid) : null,
    title: s?.title || (music ? 'Untitled album' : 'Untitled show'),
    sub,
    img: s?.img, art2: s?.art2,
    glyph: music ? '💿' : '🎙',
    nofollow: pi,
    fav: guid ? favoriteButtonHtml({ kind: 'show', guid, medium: s.medium ?? null, label: s.title || '' }) : '',
    boost: canBoost ? { kind: 'show', data: { 'data-guid': guid, 'data-feed-url': isSafeUrl(s.feed) ? s.feed : '', 'data-title': s.title || '', 'data-noun': noun } } : null,
  })
}

/**
 * An episode or a song, off /api/v1/episodes' record:
 * { guid, title, img, date, show: { guid, title, img, art2, feed, medium, author } }.
 * The line under the title names the show and the air date for an episode,
 * the album and the artist for a song.
 *
 * `opts` is for a list beyond /search (the songs of a playlist, 2026-12-18):
 * `sub2` a second line, `linkShow` the episode link carrying its show (a song
 * our index lacks has its page through Podcast Index, which needs the show),
 * `nofollow` for such a page, `asSong` to show it as a song whatever its feed
 * declares. With none of them the row is /search's, byte for byte.
 */
export function episodeRowHtml(e, { sub2 = '', linkShow = false, nofollow = false, asSong = false } = {}) {
  const show = e?.show || {}
  const showGuid = realGuid(show.guid)
  // `asSong`: a playlist's row is a song whatever its feed declares (a musicL
  // list holds music), so it reads as a track and its Boost says "track". The
  // heart still publishes only the medium the feed itself declares.
  const music = asSong || show.medium === 'music'
  const sub = music
    ? [show.title, show.author && show.author !== show.title ? show.author : null].filter(Boolean).join(' · ')
    : [show.title, fmtDate(e?.date)].filter(Boolean).join(' · ')
  const item = typeof e?.guid === 'string' && e.guid.trim() ? e.guid.trim() : null
  return resultRowHtml({
    href: item ? episodePageHref(item, e.title, linkShow ? showGuid : null) : null,
    title: e?.title || (music ? 'Untitled track' : 'Untitled episode'),
    sub,
    sub2,
    nofollow,
    img: e?.img || show.img, art2: show.art2,
    glyph: music ? '🎵' : '🎙',
    fav: showGuid && item ? favoriteButtonHtml({ kind: 'episode', guid: showGuid, itemGuid: item, medium: show.medium ?? null, label: e.title || '' }) : '',
    boost: showGuid && item ? {
      kind: 'episode',
      data: {
        'data-guid': item,
        'data-show-guid': showGuid,
        'data-feed-url': isSafeUrl(show.feed) ? show.feed : '',
        'data-title': e.title || '',
        'data-show-title': show.title || '',
        'data-noun': music ? 'track' : 'episode',
        'data-boost-url': episodeBoostLink({ itemGuid: item, title: e.title || '', podcastGuid: showGuid }) || '',
      },
    } : null,
  })
}

/** An artist, off /api/v1/publishers: { guid, title, img, art2, albums }. */
export function artistRowHtml(p) {
  const guid = realGuid(p?.guid)
  const n = Number(p?.albums) || 0
  return resultRowHtml({
    href: guid && p.title ? publisherPageHref(guid) : null,
    title: p?.title || 'Unknown artist',
    sub: n ? `${n} album${n === 1 ? '' : 's'}` : '',
    img: p?.img, art2: p?.art2,
    glyph: '🎤',
    fav: guid ? favoriteButtonHtml({ kind: 'artist', guid, label: p.title || '' }) : '',
  })
}

/** A member, off /api/v1/members: { npub, pk, name, pic }. Round, no verbs. */
export function memberRowHtml(m) {
  const npub = typeof m?.npub === 'string' ? m.npub : ''
  const short = npub ? `${npub.slice(0, 12)}…` : 'Member'
  return resultRowHtml({
    href: boosterPageHref(m?.npub, m?.pk),
    title: m?.name || short,
    sub: m?.name ? short : '',
    img: m?.pic,
    glyph: '👤',
    round: true,
  })
}
