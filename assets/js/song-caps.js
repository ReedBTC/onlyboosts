/* song-caps.js — the per-album and per-artist caps of the song rails, two-sided.
 *
 * Imported by recommend-rails.js (the rails in the browser) and by
 * functions/_shared/song-recommend.js (the Because rails, picked at the edge
 * by what a capped rail would show). No imports, no Date.now(), no locale.
 *
 * ⚠️ THE SONG RAILS ARE CAPPED, THE ENDPOINT IS NOT (Reed, 2026-12-19). The
 * endpoint's `songs` serve OnlyBoosts Radio too, which takes them as they come
 * ("what the app sees, I don't think we have to have that limitation"); a
 * rail of ten would fill with one album, so the rails take at most
 * SONGS_PER_ALBUM of an album and SONGS_PER_ARTIST of an artist, in the
 * endpoint's order. The artist is the album's publisher feed where it
 * declares one, else its author's name, else the album itself. */
export const SONGS_PER_ALBUM = 2
export const SONGS_PER_ARTIST = 3
export function capSongs(songs, { perAlbum = SONGS_PER_ALBUM, perArtist = SONGS_PER_ARTIST, max = 10 } = {}) {
  const albums = new Map()
  const artists = new Map()
  const out = []
  for (const s of Array.isArray(songs) ? songs : []) {
    if (out.length >= max) break
    if (!s || typeof s.guid !== 'string') continue
    const album = String(s.show?.guid || '')
    const pub = typeof s.show?.publisher === 'string' && s.show.publisher ? s.show.publisher.toLowerCase() : ''
    const author = typeof s.show?.author === 'string' ? s.show.author.trim().toLowerCase() : ''
    const artist = pub ? 'p:' + pub : author ? 'a:' + author : 'f:' + album
    if ((albums.get(album) || 0) >= perAlbum || (artists.get(artist) || 0) >= perArtist) continue
    albums.set(album, (albums.get(album) || 0) + 1)
    artists.set(artist, (artists.get(artist) || 0) + 1)
    out.push(s)
  }
  return out
}
