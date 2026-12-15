// Holds a secret key: importing this from browser code is a build error.
import 'server-only'
// Server-only IGDB (via Twitch OAuth) provider. Returns the same shapes as
// lib/rawg.ts so it can stand in for RAWG behind the METADATA_PROVIDER flag.
// Auth: client-credentials app token (cached). Requests: POST apicalypse bodies.

import type { RawgSearchResult, RawgGameDetail, RawgScreenshot, RawgAddition, GameCompany, GameExtras, DeveloperGamesInfo, RelatedGame } from './rawg'
import { EMPTY_GAME_EXTRAS } from './rawg'
import { SEARCH_PAGE_SIZE } from './rawg'
import { orderVideos, pickAgeRating, playersLine, storeLinks, isUpcoming, releaseLines, splitAddOns, platformNames, type StoreGame, type StoreRelated } from './store-page'
import { ARTWORK_FIELDS, bannerPictureIds, pictureArtworks, type IgdbArtwork } from './igdb-artworks'
import { rankSearchResults, mergeById, apicalypseString, slugPrefix, FULL_GAME_TYPES, type RankCandidate } from './search-ranking'

const TIMEOUT_MS = 8000

// ── Image URL builders ──────────────────────────────────────────────────────
function coverUrl(imageId: string | undefined | null): string | null {
  // t_cover_big_2x (528×748) — portrait box art; last-resort for the card/hero.
  return imageId ? `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${imageId}.jpg` : null
}
// Landscape image for the card/hero (matches RAWG's landscape background_image).
function landscapeUrl(imageId: string): string {
  return `https://images.igdb.com/igdb/image/upload/t_720p/${imageId}.jpg`
}
// Large landscape key-art banner (IGDB-style game-page hero).
function bannerUrl(imageId: string): string {
  return `https://images.igdb.com/igdb/image/upload/t_1080p/${imageId}.jpg`
}
// A landscape artwork for the page banner. Games have artworks in many shapes
// (portrait posters, 16:9 key art, ultra-wide banners) in arbitrary order, so
// keep only landscape ones (ratio ≥ 1.3) and take the highest-resolution — that
// fills a 16:9 hero cleanly. Returns null if none are landscape (→ screenshot).
function artworkImage(g: { artworks?: IgdbArtwork[] }): string | null {
  const landscape = pictureArtworks(g.artworks)
  return landscape[0]?.image_id ? bannerUrl(landscape[0].image_id) : null
}
function screenshotUrl(imageId: string): string {
  return `https://images.igdb.com/igdb/image/upload/t_1080p/${imageId}.jpg`
}
// The card/hero image (landscape). Prefer a screenshot (no baked-in title text,
// so it doesn't clash with the title the card overlays), then artwork (key art —
// often has the logo), then the portrait cover as a last resort.
function heroImage(g: { artworks?: IgdbArtwork[]; screenshots?: Array<{ image_id?: string }>; cover?: { image_id?: string } }): string | null {
  const shot = g.screenshots?.find(s => s.image_id)?.image_id
  if (shot) return landscapeUrl(shot)
  const art = pictureArtworks(g.artworks, 0)[0]?.image_id
  if (art) return landscapeUrl(art)
  return coverUrl(g.cover?.image_id)
}
function releasedFrom(ts: number | undefined | null): string | null {
  return ts ? new Date(ts * 1000).toISOString().slice(0, 10) : null
}
type IgdbCompany = { company?: { name?: string }; developer?: boolean }
function developersFrom(ic: IgdbCompany[] | undefined): Array<{ name: string }> {
  return (ic ?? []).filter(c => c.developer && c.company?.name).map(c => ({ name: c.company!.name! }))
}

// ── Auth: cached app access token ───────────────────────────────────────────
let cached: { token: string; expiresAt: number } | null = null

async function getToken(): Promise<string | null> {
  const id = process.env.IGDB_CLIENT_ID
  const secret = process.env.IGDB_CLIENT_SECRET
  if (!id || !secret) return null
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token
  try {
    const res = await fetch(
      `https://id.twitch.tv/oauth2/token?client_id=${id}&client_secret=${secret}&grant_type=client_credentials`,
      { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS) },
    )
    if (!res.ok) return null
    const data = await res.json() as { access_token?: string; expires_in?: number }
    if (!data.access_token) return null
    cached = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 }
    return cached.token
  } catch {
    return null
  }
}

// ── Rate limit: IGDB allows 4 requests/second ───────────────────────────────
let lastRequest = 0
async function throttle() {
  const gap = 260 - (Date.now() - lastRequest)
  if (gap > 0) await new Promise(r => setTimeout(r, gap))
  lastRequest = Date.now()
}

// Run an apicalypse query, reporting whether the request itself succeeded.
//
// Most callers only want the rows and treat any failure as "nothing found"
// (igdbQuery below). One does not: deciding that a Steam app is not a game is
// an answer worth caching, and a failed request must never be mistaken for it.
async function igdbTry<T = unknown>(
  endpoint: string,
  body: string,
  retry = true,
): Promise<{ ok: boolean; rows: T[] }> {
  const id = process.env.IGDB_CLIENT_ID
  const token = await getToken()
  if (!id || !token) return { ok: false, rows: [] }
  try {
    await throttle()
    const res = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
      method: 'POST',
      headers: { 'Client-ID': id, Authorization: `Bearer ${token}`, Accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (res.status === 401 && retry) { cached = null; return igdbTry<T>(endpoint, body, false) }
    if (!res.ok) return { ok: false, rows: [] }
    return { ok: true, rows: await res.json() as T[] }
  } catch {
    return { ok: false, rows: [] }
  }
}

// Run an apicalypse query. Returns [] on any failure (mirrors lib/rawg fallback).
async function igdbQuery<T = unknown>(endpoint: string, body: string): Promise<T[]> {
  return (await igdbTry<T>(endpoint, body)).rows
}

const DETAIL_FIELDS = `name, summary, first_release_date, cover.image_id, ${ARTWORK_FIELDS}, screenshots.image_id, genres.name, involved_companies.company.name, involved_companies.developer`

type IgdbGame = {
  id: number
  name: string
  summary?: string
  first_release_date?: number
  cover?: { image_id?: string }
  artworks?: IgdbArtwork[]
  screenshots?: Array<{ image_id?: string }>
  genres?: Array<{ name: string }>
  involved_companies?: IgdbCompany[]
  // Only requested by getGameDetail, so absent on search results.
  external_games?: Array<{ uid?: string; external_game_source?: number }>
}

// ── Public API (mirrors lib/rawg.ts) ────────────────────────────────────────

// Fields the re-ranking in lib/search-ranking.ts reads, on top of the display ones.
const RANK_FIELDS = 'game_type, version_parent, total_rating_count, hypes'
// How many rows the plain text search contributes to the ranking pool. The
// pool is ranked as a whole and then paged locally, so this also bounds how
// many pages a search can have.
const SEARCH_POOL_SIZE = 50

type IgdbRankedGame = IgdbGame & RankCandidate

/**
 * Three result sets, ranked together:
 *
 *   search — IGDB's own full-text search, the broad net.
 *   exact  — case-insensitive exact title. Full-text ranking can bury an
 *            exact title under its own expansions ("World of Warcraft").
 *   prefix — the most-rated full games whose title starts with the query, so
 *            "Cyber" reaches Cyberpunk 2077 even where full-text search would
 *            rather match whole words.
 *
 * Two requests, not one. `search` cannot go in a `multiquery`: IGDB answers
 * any multiquery containing it with an empty array and a 200 — verified live,
 * even with `search` as the only sub-query — so bundling all three silently
 * turned every search into zero results. `exact` and `prefix` are plain
 * `where` clauses and multiquery fine.
 *
 * Each half degrades on its own: a failed search still leaves the exact and
 * prefix sets, and a failed multiquery still leaves the plain search — the
 * old behaviour — rather than nothing.
 */
async function searchPool(query: string, platformId?: number): Promise<IgdbRankedGame[]> {
  const q = apicalypseString(query)
  const fields = `fields ${DETAIL_FIELDS}, ${RANK_FIELDS};`
  const fullGame = `game_type = (${FULL_GAME_TYPES.join(',')}) & version_parent = null`
  // Only games released on one console (the emulator's), when asked.
  const platform = platformId != null ? Math.trunc(platformId) : null
  const onPlatform = platform != null ? ` & platforms = (${platform})` : ''
  const searchWhere = platform != null ? ` where platforms = (${platform});` : ''

  const search = await igdbQuery<IgdbRankedGame>('games', `search "${q}"; ${fields}${searchWhere} limit ${SEARCH_POOL_SIZE};`)
  // Punctuation-blind starts-with match on the slug (see slugPrefix), so a
  // half-typed title without its ":" or "'" still finds the game.
  const slug = slugPrefix(query)
  const sets = await igdbQuery<{ name: string; result: IgdbRankedGame[] }>('multiquery', [
    `query games "exact" { ${fields} where name ~ "${q}"${onPlatform}; limit 10; };`,
    `query games "prefix" { ${fields} where name ~ "${q}"* & ${fullGame}${onPlatform}; sort total_rating_count desc; limit 20; };`,
    ...(slug.length >= 2
      ? [`query games "slug" { ${fields} where slug ~ "${slug}"* & ${fullGame}${onPlatform}; sort total_rating_count desc; limit 20; };`]
      : []),
  ].join('\n'))
  const set = (name: string) => sets.find(r => r.name === name)?.result ?? []

  // Search first: mergeById keeps the first copy, and the ranking's final
  // tie-break is position, so IGDB's own relevance order survives for ties.
  return mergeById(search, set('exact'), set('prefix'), set('slug'))
}

export async function searchGames(query: string, page = 1): Promise<RawgSearchResult[]> {
  const ranked = rankSearchResults(query, await searchPool(query))
  const games = ranked.slice((page - 1) * SEARCH_PAGE_SIZE, page * SEARCH_PAGE_SIZE)
  return games.map(g => ({
    id: g.id,
    name: g.name,
    released: releasedFrom(g.first_release_date),
    background_image: heroImage(g),
    cover_image: coverUrl(g.cover?.image_id),
    developers: developersFrom(g.involved_companies),
  }))
}

/**
 * The best matches for a name among games released on one console (an IGDB
 * platform id), for the tracker's emulator mode: the same pool and ranking as
 * the site's search box, limited to that platform.
 */
export async function searchGamesOnPlatform(query: string, platformId: number, limit = 5): Promise<RawgSearchResult[]> {
  const ranked = rankSearchResults(query, await searchPool(query, platformId))
  return ranked.slice(0, limit).map(g => ({
    id: g.id,
    name: g.name,
    released: releasedFrom(g.first_release_date),
    background_image: heroImage(g),
    cover_image: coverUrl(g.cover?.image_id),
    developers: developersFrom(g.involved_companies),
  }))
}

export async function getGameDetail(id: number): Promise<RawgGameDetail | null> {
  // The external ids ride along with the detail rather than costing a query of
  // their own, which is what lets every add/edit path store a Steam app id for
  // free. Added here and not to DETAIL_FIELDS itself, because searchGames uses
  // that too and has no use for them.
  const games = await igdbQuery<IgdbGame>('games',
    `fields ${DETAIL_FIELDS}, external_games.uid, external_games.external_game_source; where id = ${id}; limit 1;`)
  const g = games[0]
  if (!g) return null
  return {
    id: g.id,
    name: g.name,
    description_raw: g.summary ?? null,
    background_image: heroImage(g),
    cover_image: coverUrl(g.cover?.image_id),
    artwork_image: artworkImage(g),
    released: releasedFrom(g.first_release_date),
    developers: developersFrom(g.involved_companies),
    genres: (g.genres ?? []).map(x => ({ name: x.name })),
    dominant_color: null, // IGDB provides no dominant colour
    saturated_color: null,
    steam_app_id: steamAppIdFrom(g.external_games),
  }
}

// All of a game's landscape images (for the form's image chooser): landscape
// artworks (highest-resolution first — the same order artworkImage() prefers)
// followed by screenshots. De-duped, all at t_1080p so a picked URL matches what
// getGameDetail would store. Returns [] on failure or if the game has none.
export async function getGameImages(id: number): Promise<string[]> {
  const games = await igdbQuery<IgdbGame>('games',
    `fields ${ARTWORK_FIELDS}, screenshots.image_id; where id = ${id}; limit 1;`)
  const g = games[0]
  if (!g) return []
  const artworks = pictureArtworks(g.artworks)
    .map(a => bannerUrl(a.image_id!))
  const shots = (g.screenshots ?? [])
    .filter(s => s.image_id)
    .map(s => screenshotUrl(s.image_id!))
  return Array.from(new Set([...artworks, ...shots]))
}

// The pictures the profile / My Games banner rotates through, a new one each
// day (lib/hero-banner.ts): its key art without a logo, else its screenshots,
// else its other artwork (bannerPictureIds). Returns [] on failure.
export async function getBannerImages(id: number): Promise<string[]> {
  return (await getBannerData(id)).images
}

// The same pictures plus the game's Steam app id, in one query, for the banner
// chain (lib/banner-sources.ts), which tries Steam's own hero image first.
// `ok` is false when IGDB couldn't be reached (so the caller doesn't cache it).
export async function getBannerData(id: number): Promise<{ ok: boolean; images: string[]; steamAppId: number | null }> {
  const { ok, rows } = await igdbTry<IgdbGame>('games',
    `fields ${ARTWORK_FIELDS}, screenshots.image_id, external_games.uid, external_games.external_game_source; where id = ${id}; limit 1;`)
  const g = rows[0]
  if (!g) return { ok, images: [], steamAppId: null }
  return {
    ok,
    images: bannerPictureIds(g.artworks, g.screenshots)
      .map(p => p.kind === 'artwork' ? bannerUrl(p.id) : screenshotUrl(p.id)),
    steamAppId: steamAppIdFrom(g.external_games),
  }
}

// ── Gaming-industry events (dashboard "Upcoming Events" card) ────────────────
export type IgdbEventNetwork = { type: string; url: string }
export type IgdbEvent = {
  id: number; name: string; startTime: number; endTime: number | null
  liveStreamUrl: string | null; logoUrl: string | null; networks: IgdbEventNetwork[]
}

type IgdbEventRow = {
  id: number; name: string; start_time?: number; end_time?: number; live_stream_url?: string
  event_logo?: { image_id?: string }
  event_networks?: Array<{ url?: string; network_type?: { name?: string } }>
}

// Map event_networks → {type, url}, keeping only valid entries and one per type.
// "Official website" is dropped — the card shows streaming/social links only.
function eventNetworks(raw: IgdbEventRow['event_networks']): IgdbEventNetwork[] {
  const seen = new Set<string>()
  const out: IgdbEventNetwork[] = []
  for (const n of raw ?? []) {
    const type = n.network_type?.name
    if (!type || !n.url || seen.has(type) || type === 'Official website') continue
    seen.add(type)
    out.push({ type, url: n.url })
  }
  return out
}

const EVENT_FIELDS = 'fields name, start_time, end_time, live_stream_url, event_logo.image_id, event_networks.url, event_networks.network_type.name;'

function toEvent(r: IgdbEventRow): IgdbEvent {
  return {
    id: r.id,
    name: r.name,
    startTime: r.start_time!,
    endTime: r.end_time ?? null,
    liveStreamUrl: r.live_stream_url ?? null,
    logoUrl: r.event_logo?.image_id ? bannerUrl(r.event_logo.image_id) : null,
    networks: eventNetworks(r.event_networks),
  }
}

// Up to `limit` events for the dashboard card, prioritising the soonest future
// events (soonest first); if there aren't enough, the remaining slots are filled
// with the most recent past events (so the card always shows `limit` when the
// DB has that many). start_time/end_time are Unix seconds. [] on failure.
export async function getUpcomingEvents(limit = 5): Promise<IgdbEvent[]> {
  const now = Math.floor(Date.now() / 1000)
  const future = await igdbQuery<IgdbEventRow>(
    'events',
    `${EVENT_FIELDS} where start_time > ${now}; sort start_time asc; limit ${limit};`,
  )
  const events = future.filter(r => r.start_time).map(toEvent)
  if (events.length < limit) {
    const past = await igdbQuery<IgdbEventRow>(
      'events',
      `${EVENT_FIELDS} where start_time < ${now}; sort start_time desc; limit ${limit - events.length};`,
    )
    events.push(...past.filter(r => r.start_time).map(toEvent))
  }
  // Earliest date at the top, later dates below; events that have already finished
  // (ended before today) are pushed to the bottom regardless of their date.
  const todayStr = new Date().toISOString().slice(0, 10)
  const dayOf = (e: IgdbEvent) => new Date((e.endTime ?? e.startTime) * 1000).toISOString().slice(0, 10)
  events.sort((a, b) => {
    const aDone = dayOf(a) < todayStr
    const bDone = dayOf(b) < todayStr
    if (aDone !== bDone) return aDone ? 1 : -1
    return a.startTime - b.startTime
  })
  return events.slice(0, limit)
}

// Events happening today (UTC), for the "showcase live today" notification.
export async function getEventsToday(): Promise<IgdbEvent[]> {
  const todayStr = new Date().toISOString().slice(0, 10)
  const start = Math.floor(new Date(`${todayStr}T00:00:00Z`).getTime() / 1000)
  const end = start + 86400
  const rows = await igdbQuery<IgdbEventRow>(
    'events',
    `${EVENT_FIELDS} where start_time >= ${start} & start_time < ${end}; sort start_time asc; limit 20;`,
  )
  return rows.filter(r => r.start_time).map(toEvent)
}

// Most anticipated upcoming games — future releases ranked by IGDB hype
// (pre-release excitement). Excludes DLC/editions (game_type 0, no
// version_parent) and cancelled titles. Ordered most-hyped first.
export async function getAnticipatedGames(limit = 12): Promise<RelatedGame[]> {
  const now = Math.floor(Date.now() / 1000)
  const rows = await igdbQuery<{ id: number; name: string; first_release_date?: number; cover?: { image_id?: string }; screenshots?: Array<{ image_id?: string }>; artworks?: IgdbArtwork[]; game_status?: number }>(
    'games',
    `fields name, first_release_date, cover.image_id, screenshots.image_id, ${ARTWORK_FIELDS}, game_status; where first_release_date > ${now} & hypes > 0 & game_type = 0 & version_parent = null; sort hypes desc; limit ${limit + 8};`)
  return rows
    .filter(g => g.game_status !== 6) // drop cancelled
    .map(g => ({
      id: g.id,
      name: g.name,
      coverUrl: coverUrl(g.cover?.image_id),
      released: releasedFrom(g.first_release_date),
      bannerUrl: heroImage(g), // landscape screenshot → artwork → cover
    }))
    .slice(0, limit)
}

// Company logo — logos are transparent PNGs, so use .png (not .jpg).
function companyLogoUrl(imageId: string | undefined | null): string | null {
  return imageId ? `https://images.igdb.com/igdb/image/upload/t_logo_med/${imageId}.png` : null
}

// Rich "About" metadata: involved companies (with roles + logos) plus a facts
// block (modes, perspectives, themes, franchise, engine, critic score).
export async function getGameExtras(id: number): Promise<GameExtras> {
  type Row = {
    involved_companies?: Array<{
      developer?: boolean; publisher?: boolean; porting?: boolean
      company?: { name?: string; logo?: { image_id?: string } }
    }>
    game_modes?: Array<{ name: string }>
    player_perspectives?: Array<{ name: string }>
    themes?: Array<{ name: string }>
    franchises?: Array<{ name: string }>
    game_engines?: Array<{ name: string }>
    aggregated_rating?: number
    aggregated_rating_count?: number
    rating?: number
    rating_count?: number
    external_games?: Array<{ uid?: string; external_game_source?: number }>
  }
  const rows = await igdbQuery<Row>('games',
    `fields involved_companies.developer, involved_companies.publisher, involved_companies.porting, involved_companies.company.name, involved_companies.company.logo.image_id, game_modes.name, player_perspectives.name, themes.name, franchises.name, game_engines.name, aggregated_rating, aggregated_rating_count, rating, rating_count, external_games.uid, external_games.external_game_source; where id = ${id}; limit 1;`)
  const g = rows[0]
  if (!g) return EMPTY_GAME_EXTRAS

  // Collapse involved_companies → one entry per company, merging its role(s).
  const byName = new Map<string, GameCompany>()
  for (const ic of g.involved_companies ?? []) {
    const name = ic.company?.name
    if (!name) continue
    const roles: string[] = []
    if (ic.developer) roles.push('Developer')
    if (ic.publisher) roles.push('Publisher')
    if (ic.porting) roles.push('Porting')
    // Support (supporting) companies are intentionally not listed.
    if (roles.length === 0) continue
    const existing = byName.get(name)
    if (existing) { for (const r of roles) if (!existing.roles.includes(r)) existing.roles.push(r) }
    else byName.set(name, { name, logoUrl: companyLogoUrl(ic.company?.logo?.image_id), roles })
  }
  // Show a single, most-specific role per company: a company that both
  // publishes and does something more specific (developing/porting) shows the
  // specific role, not "Publisher · Porting".
  const rolePick = ['Developer', 'Porting', 'Publisher']
  const roleSort: Record<string, number> = { Developer: 0, Publisher: 1, Porting: 2 }
  const companies = Array.from(byName.values())
    .map(c => ({ ...c, roles: [rolePick.find(r => c.roles.includes(r)) ?? c.roles[0] ?? 'Involved'] }))
    .sort((a, b) => (roleSort[a.roles[0]] ?? 3) - (roleSort[b.roles[0]] ?? 3))

  return {
    companies,
    gameModes: (g.game_modes ?? []).map(x => x.name),
    playerPerspectives: (g.player_perspectives ?? []).map(x => x.name),
    themes: (g.themes ?? []).map(x => x.name),
    franchise: g.franchises?.[0]?.name ?? null,
    engines: (g.game_engines ?? []).map(x => x.name),
    criticRating: g.aggregated_rating != null ? Math.round(g.aggregated_rating) : null,
    criticRatingCount: g.aggregated_rating_count ?? null,
    userRating: g.rating != null ? Math.round(g.rating) : null,
    userRatingCount: g.rating_count ?? null,
    // external_game_source 1 = Steam. A game can carry many external ids
    // (GOG, Epic, PlayStation…) in arbitrary order, so filter rather than
    // taking the first. uid is a string; the app id is numeric.
    steamAppId: steamAppIdFrom(g.external_games),
  }
}

// Exported for its unit tests — the filtering is the part that can silently
// regress into "first external id wins", which would point at the wrong store.
export function steamAppIdFrom(
  external: Array<{ uid?: string; external_game_source?: number }> | undefined,
): number | null {
  for (const e of external ?? []) {
    if (e.external_game_source !== 1 || !e.uid) continue
    const n = Number(e.uid)
    if (Number.isInteger(n) && n > 0) return n
  }
  return null
}

// Mainline games by the game's developer. Excludes the game itself, plus DLC,
// expansions, bundles, and alternate editions (game_type = 0 "Main Game" and no
// version_parent). Ordered oldest → newest.
export async function getDeveloperGames(id: number): Promise<DeveloperGamesInfo> {
  const grows = await igdbQuery<{ involved_companies?: Array<{ developer?: boolean; company?: { id: number; name: string } }> }>(
    'games', `fields involved_companies.developer, involved_companies.company.id, involved_companies.company.name; where id = ${id}; limit 1;`)
  const dev = (grows[0]?.involved_companies ?? []).find(ic => ic.developer && ic.company?.id)?.company
  if (!dev) return null

  const games = await igdbQuery<{ id: number; name: string; first_release_date?: number; cover?: { image_id?: string }; game_status?: number }>(
    'games',
    `fields name, first_release_date, cover.image_id, game_status; where involved_companies.company = ${dev.id} & involved_companies.developer = true & game_type = 0 & version_parent = null; sort first_release_date asc; limit 50;`)
  const list = games
    // Drop the current game and any cancelled titles (game_status 6 = Cancelled).
    .filter(g => g.id !== id && g.game_status !== 6)
    .map(g => ({ id: g.id, name: g.name, coverUrl: coverUrl(g.cover?.image_id), released: releasedFrom(g.first_release_date) }))
    // Newest → oldest by release date; undated (unannounced/upcoming) titles go first.
    .sort((a, b) => {
      if (!a.released) return b.released ? -1 : 0
      if (!b.released) return 1
      return b.released.localeCompare(a.released)
    })
  if (list.length === 0) return null
  return { developer: dev.name, games: list }
}

// ── Store page (lib/store-page.ts) ──────────────────────────────────────────

/**
 * The picture beside the store page's trailer, a fixed wide box (460×215),
 * for a game Steam has no header image for (the page tries Steam's first,
 * StoreCapsule). The game's key art with its logo on it (IGDB artwork type 3)
 * when one is close to the box's shape, as the nearest thing to its main
 * artwork (nothing is printed over this box, so the logo doesn't clash);
 * else the best picture artwork of that shape (pictureArtworks), else a
 * screenshot, else nothing. Artworks come in every shape, and some are bare
 * logos (Days Gone's is a letterbox of its title), so the shape check stays.
 */
function capsuleImage(g: { artworks?: IgdbArtwork[]; screenshots?: Array<{ image_id?: string }> }): string | null {
  const keyArt = (g.artworks ?? [])
    .filter(a => a.artwork_type === 3 && a.image_id && a.width && a.height && !a.alpha_channel
      && a.width / a.height >= 1.6 && a.width / a.height <= 2.4)
    .sort((a, b) => (b.width! * b.height!) - (a.width! * a.height!))
  if (keyArt[0]?.image_id) return landscapeUrl(keyArt[0].image_id)
  const fits = pictureArtworks(g.artworks, 1.6, 2.4)
  if (fits[0]?.image_id) return landscapeUrl(fits[0].image_id)
  const shot = g.screenshots?.find(s => s.image_id)?.image_id
  return shot ? landscapeUrl(shot) : null
}

type IgdbRelated = { id: number; name: string; first_release_date?: number }
const RELATED_FIELDS = (prefix: string) => ['name', 'first_release_date'].map(f => `${prefix}.${f}`).join(', ')

function toRelated(g: IgdbRelated, nowMs: number): StoreRelated {
  return {
    id: g.id,
    name: g.name,
    year: g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : null,
    upcoming: !g.first_release_date || g.first_release_date * 1000 > nowMs,
  }
}

/**
 * Everything the store page shows about one game, in two IGDB queries (the
 * game itself, then its editions). Null if IGDB has no such game. Cached by
 * lib/data/store-game.ts; never call it per request without that.
 */
export async function getStoreGame(id: number): Promise<StoreGame | null> {
  if (!Number.isInteger(id) || id <= 0) return null
  const fields = [
    'name', 'summary', 'first_release_date', 'aggregated_rating', 'aggregated_rating_count', 'rating', 'rating_count',
    'genres.name', 'themes.name', 'player_perspectives.name', 'game_modes.name',
    'multiplayer_modes.onlinemax', 'multiplayer_modes.offlinemax', 'multiplayer_modes.onlinecoopmax', 'multiplayer_modes.offlinecoopmax',
    'multiplayer_modes.onlinecoop', 'multiplayer_modes.offlinecoop', 'multiplayer_modes.lancoop', 'multiplayer_modes.splitscreen',
    'involved_companies.developer', 'involved_companies.company.name',
    'platforms.name', 'platforms.abbreviation',
    'age_ratings.organization.name', 'age_ratings.rating_category.rating',
    'cover.image_id', ARTWORK_FIELDS, 'screenshots.image_id',
    'videos.name', 'videos.video_id', 'websites.url', 'websites.type.type',
    'external_games.uid', 'external_games.external_game_source',
    'release_dates.date', 'release_dates.platform.abbreviation', 'release_dates.platform.name',
    RELATED_FIELDS('expansions'), RELATED_FIELDS('standalone_expansions'), RELATED_FIELDS('dlcs'),
  ].join(', ')
  type Raw = {
    id: number; name: string; summary?: string; first_release_date?: number
    aggregated_rating?: number; aggregated_rating_count?: number; rating?: number; rating_count?: number
    genres?: Array<{ name: string }>; themes?: Array<{ name: string }>; player_perspectives?: Array<{ name: string }>; game_modes?: Array<{ name: string }>
    multiplayer_modes?: Parameters<typeof playersLine>[1]
    involved_companies?: Array<{ developer?: boolean; company?: { name?: string } }>
    platforms?: Array<{ name?: string; abbreviation?: string }>
    age_ratings?: Parameters<typeof pickAgeRating>[0]
    cover?: { image_id?: string }; artworks?: IgdbArtwork[]; screenshots?: Array<{ image_id?: string }>
    videos?: Array<{ name?: string; video_id?: string }>
    websites?: Parameters<typeof storeLinks>[0]
    external_games?: Array<{ uid?: string; external_game_source?: number }>
    release_dates?: Parameters<typeof releaseLines>[0]
    expansions?: IgdbRelated[]; standalone_expansions?: IgdbRelated[]; dlcs?: IgdbRelated[]
  }
  const [g] = await igdbQuery<Raw>('games', `fields ${fields}; where id = ${id}; limit 1;`)
  if (!g) return null
  const editions = await igdbQuery<IgdbRelated>('games', `fields name, first_release_date; where version_parent = ${id}; sort first_release_date asc; limit 20;`)

  const now = Date.now()
  const upcoming = isUpcoming(g.first_release_date ?? null, now)
  const { cards, small } = splitAddOns(
    [...(g.expansions ?? []), ...(g.standalone_expansions ?? [])].map(x => toRelated(x, now)),
    (g.dlcs ?? []).map(x => toRelated(x, now)),
  )
  const names = (list?: Array<{ name: string }>) => (list ?? []).map(x => x.name)

  return {
    id: g.id,
    name: g.name,
    summary: g.summary?.trim() || null,
    releaseDate: g.first_release_date ?? null,
    criticScore: g.aggregated_rating != null ? Math.round(g.aggregated_rating) : null,
    criticCount: g.aggregated_rating_count ?? 0,
    playerScore: g.rating != null && (g.rating_count ?? 0) > 0 ? Math.round(g.rating) : null,
    playerCount: g.rating_count ?? 0,
    developer: (g.involved_companies ?? []).find(c => c.developer && c.company?.name)?.company?.name ?? null,
    genres: names(g.genres),
    tags: [...names(g.themes), ...names(g.player_perspectives)].filter(t => t !== 'Action' || !names(g.genres).includes('Action')).slice(0, 4),
    platforms: platformNames(g.platforms),
    ageRating: pickAgeRating(g.age_ratings),
    players: playersLine(names(g.game_modes), g.multiplayer_modes),
    cover: coverUrl(g.cover?.image_id),
    banner: artworkImage(g) ?? (g.screenshots?.[0]?.image_id ? bannerUrl(g.screenshots[0].image_id) : null),
    capsule: capsuleImage(g),
    screenshots: (g.screenshots ?? []).filter(s => s.image_id).slice(0, 10).map(s => screenshotUrl(s.image_id!)),
    videos: orderVideos((g.videos ?? []).filter(v => v.video_id).map(v => ({ name: v.name || 'Trailer', youtubeId: v.video_id! }))),
    storeLinks: storeLinks(g.websites),
    releaseLines: upcoming ? releaseLines(g.release_dates) : [],
    steamAppId: steamAppIdFrom(g.external_games),
    dlc: cards,
    smallDlc: small,
    editions: editions.map(e => toRelated(e, now)),
  }
}

export async function getGameScreenshots(id: number): Promise<RawgScreenshot[]> {
  const shots = await igdbQuery<{ id: number; image_id: string }>('screenshots',
    `fields image_id; where game = ${id}; limit 8;`)
  return shots.map(s => ({ id: s.id, image: screenshotUrl(s.image_id) }))
}

export async function getGameAdditions(id: number): Promise<RawgAddition[]> {
  type Related = { id: number; name: string; first_release_date?: number; cover?: { image_id?: string } }
  const rows = await igdbQuery<{ dlcs?: Related[]; expansions?: Related[] }>('games',
    `fields dlcs.name, dlcs.first_release_date, dlcs.cover.image_id, expansions.name, expansions.first_release_date, expansions.cover.image_id; where id = ${id}; limit 1;`)
  const row = rows[0]
  if (!row) return []
  const all = [...(row.dlcs ?? []), ...(row.expansions ?? [])]
  return all.map(r => ({
    id: r.id,
    name: r.name,
    background_image: coverUrl(r.cover?.image_id),
    released: releasedFrom(r.first_release_date),
  }))
}

/**
 * Which game is this Steam app?
 *
 * The inverse of `steamAppIdFrom`, and the one lookup that needs no name
 * matching at all: the agent knows the app id of what is running, and this
 * turns it into the IGDB game exactly.
 *
 * Queries the `external_games` endpoint rather than filtering `games` on a
 * nested field, because external ids are what that endpoint is keyed on.
 *
 * `ok` separates the two ways this can come back empty. A Steam app with no
 * IGDB entry is how Blender, Wallpaper Engine and the Steamworks
 * redistributables are told apart from games, so that answer is worth caching
 * forever — whereas a request that simply did not get through must not be,
 * or one bad minute would mark a real game as not-a-game permanently.
 */
export async function gameFromSteamAppId(
  appId: number,
): Promise<{ ok: boolean; game: { id: number; name: string } | null }> {
  if (!Number.isInteger(appId) || appId <= 0) return { ok: true, game: null }
  if (!process.env.IGDB_CLIENT_ID || !process.env.IGDB_CLIENT_SECRET) {
    return { ok: false, game: null }
  }

  const { ok, rows } = await igdbTry<{ game?: { id?: number; name?: string } }>(
    'external_games',
    `fields game.id, game.name; where external_game_source = 1 & uid = "${appId}"; limit 5;`)
  if (!ok) return { ok: false, game: null }

  const hit = rows.find(r => r.game?.id && r.game?.name)
  if (!hit?.game?.id || !hit.game.name) return { ok: true, game: null }
  return { ok: true, game: { id: hit.game.id, name: hit.game.name } }
}

/**
 * The base game a special edition belongs to, if IGDB records one.
 *
 * IGDB uses two different fields for this, inconsistently, depending on who
 * curated the entry: `version_parent` for some re-releases (e.g.
 * "Borderlands 3: Deluxe Edition"), `parent_game` for others that are just as
 * much "the same game plus DLC" (confirmed live: "Dead Island: Definitive
 * Edition" — the actual edition sold on Steam as "Dead Island" today — uses
 * `parent_game`, not `version_parent`; checking only the latter would have
 * missed the exact case this exists for). Checking both, preferring
 * `version_parent`, covers both curation styles.
 *
 * Coverage either way is inconsistent — plenty of real editions aren't
 * linked at all — so a `null` here proves nothing; it just means this
 * particular route found no shortcut.
 */
/**
 * The other editions of the same game: everything joined to it by IGDB's
 * version links (`version_parent`), however many steps away. "Grand Theft
 * Auto IV" (731) ↔ "GTA IV: Complete Edition" (27912, a version of 731);
 * "The Witcher 3" (1942) ↔ "Complete Edition" (119402, a version of 1942) ↔
 * "Complete Edition: 10th Anniversary Edition" (372654, a version of the
 * Complete Edition); sibling editions too. Walks up to the original game,
 * then down through every edition of an edition. Version links only, never
 * `parent_game` (DLC, expansions, quests), which are different things to
 * play. Bounded (a few steps, 200 games), and empty when IGDB can't be
 * reached, so a failed lookup only means no match.
 */
const EDITION_STEPS = 4
export async function getEditionFamily(id: number): Promise<number[]> {
  if (!Number.isInteger(id) || id <= 0) return []

  // Up: follow version_parent to the original game.
  let root = id
  const seen = new Set<number>([id])
  for (let i = 0; i < EDITION_STEPS; i++) {
    const row = (await igdbQuery<{ version_parent?: number }>('games', `fields version_parent; where id = ${root}; limit 1;`))[0]
    if (!row?.version_parent || seen.has(row.version_parent)) break
    root = row.version_parent
    seen.add(root)
  }

  // Down: every edition of the root, then editions of those, and so on.
  const family = new Set<number>([root])
  let frontier = [root]
  for (let i = 0; i < EDITION_STEPS && frontier.length > 0 && family.size < 200; i++) {
    const rows = await igdbQuery<{ id: number }>('games', `fields id; where version_parent = (${frontier.join(',')}); limit 200;`)
    frontier = rows.map(r => r.id).filter(x => !family.has(x))
    for (const x of frontier) family.add(x)
  }
  family.delete(id)
  return [...family]
}

export async function getVersionParent(id: number): Promise<number | null> {
  if (!Number.isInteger(id) || id <= 0) return null
  const rows = await igdbQuery<{ version_parent?: number; parent_game?: number }>(
    'games', `fields version_parent, parent_game; where id = ${id}; limit 1;`)
  const row = rows[0]
  return row?.version_parent ?? row?.parent_game ?? null
}
