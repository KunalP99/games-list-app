// Where the profile / My Games banner's pictures come from, best first:
//
//  1. Steam's own library hero: the wide picture behind a game's page in the
//     Steam client. The publisher's art, with the logo kept as a separate file,
//     so never a printed title. Needs only the Steam app id (stored on the game,
//     else from IGDB's external_games in the same query as step 3).
//  2. SteamGridDB heroes: community-made banner art, logos also kept apart.
//     Covers non-Steam games (by exact title). Needs STEAMGRIDDB_API_KEY;
//     skipped without one.
//  3. IGDB (or RAWG): key art without a logo, else screenshots, else other
//     artwork (bannerPictureIds, lib/igdb-artworks.ts).
//
// The first source with any picture wins. The result is cached a day per game
// (lib/hero-banner.ts), so most page views call none of these.

import { normaliseTitle } from '@/lib/search-ranking'

const TIMEOUT_MS = 3500
const STEAM_CDN = 'https://shared.steamstatic.com/store_item_assets/'
const SGDB_BASE = 'https://www.steamgriddb.com/api/v2'
/** How many SteamGridDB heroes the banner rotates through (best voted first). */
export const GRID_HEROES_MAX = 5
/** Narrower than this and it would look soft stretched across the banner. */
const GRID_HERO_MIN_WIDTH = 1600

/** A source's answer: `ok` false when it couldn't be reached (not just empty). */
export type SourceResult = { ok: boolean; images: string[] }

export type SteamAssets = {
  asset_url_format?: string
  library_hero?: string
  library_hero_2x?: string
}

/**
 * The full URL of a game's Steam library hero from the store's asset list, or
 * null. Newer games keep it under a hashed folder, which is why the path comes
 * from the store API rather than being built from the app id. Pure.
 */
export function steamHeroUrl(assets: SteamAssets | undefined | null): string | null {
  const format = assets?.asset_url_format
  const file = assets?.library_hero_2x || assets?.library_hero
  if (!format || !file || !format.includes('${FILENAME}')) return null
  return STEAM_CDN + format.replace('${FILENAME}', file)
}

export type GridHero = {
  url?: unknown; score?: unknown; style?: unknown; width?: unknown
  nsfw?: unknown; humor?: unknown; epilepsy?: unknown
}

/**
 * The SteamGridDB heroes worth showing, best first: still pictures, not the
 * blurred style (made for behind a logo), wide enough, nothing NSFW or joke,
 * sorted by votes. Defensive about shapes: it's someone else's API. Pure.
 */
export function pickGridHeroes(data: unknown): string[] {
  if (!Array.isArray(data)) return []
  return (data as GridHero[])
    .filter(h => typeof h?.url === 'string' && /^https:\/\//.test(h.url))
    .filter(h => !/\.(webm|gif)(\?|$)/i.test(h.url as string))
    .filter(h => h.style !== 'blurred')
    .filter(h => typeof h.width !== 'number' || h.width >= GRID_HERO_MIN_WIDTH)
    .filter(h => h.nsfw !== true && h.humor !== true && h.epilepsy !== true)
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    .slice(0, GRID_HEROES_MAX)
    .map(h => h.url as string)
}

/** SteamGridDB's search result whose name is exactly the title, or null. Pure. */
export function exactGridGame(results: unknown, title: string): number | null {
  if (!Array.isArray(results)) return null
  const want = normaliseTitle(title)
  if (!want) return null
  const hit = results.find(r =>
    typeof r?.id === 'number' && typeof r?.name === 'string' && normaliseTitle(r.name) === want)
  return hit ? hit.id : null
}

async function getJson(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) return { ok: false, status: res.status, body: null }
    return { ok: true, status: res.status, body: await res.json() }
  } catch {
    return { ok: false, status: 0, body: null }
  }
}

/** Steam's library hero for an app, via the store's (keyless) item API. */
export async function getSteamHero(appId: number): Promise<SourceResult> {
  const input = JSON.stringify({
    ids: [{ appid: appId }],
    context: { country_code: 'GB', language: 'english' },
    data_request: { include_assets: true },
  })
  const r = await getJson(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(input)}`)
  if (!r.ok) return { ok: false, images: [] }
  const item = (r.body as { response?: { store_items?: Array<{ assets?: SteamAssets }> } })?.response?.store_items?.[0]
  const url = steamHeroUrl(item?.assets)
  return { ok: true, images: url ? [url] : [] }
}

/** SteamGridDB heroes, by Steam app id when there is one, else by exact title. */
export async function getGridHeroes(steamAppId: number | null, title: string): Promise<SourceResult> {
  const key = process.env.STEAMGRIDDB_API_KEY
  if (!key) return { ok: true, images: [] }
  const init = { headers: { Authorization: `Bearer ${key}` } }
  const params = 'types=static&nsfw=false&humor=false&epilepsy=false'

  let path: string | null = null
  if (steamAppId) {
    path = `/heroes/steam/${steamAppId}`
  } else {
    const search = await getJson(`${SGDB_BASE}/search/autocomplete/${encodeURIComponent(title)}`, init)
    if (!search.ok) return { ok: search.status === 404, images: [] }
    const id = exactGridGame((search.body as { data?: unknown })?.data, title)
    if (id == null) return { ok: true, images: [] }
    path = `/heroes/game/${id}`
  }
  const r = await getJson(`${SGDB_BASE}${path}?${params}`, init)
  // 404 is "no such game there", an answer rather than a failure.
  if (!r.ok) return { ok: r.status === 404, images: [] }
  return { ok: true, images: pickGridHeroes((r.body as { data?: unknown })?.data) }
}

export type BannerGame = {
  title: string
  steamAppId: number | null
}

export type BannerSources = {
  /** IGDB/RAWG: its pictures, plus the Steam app id when it knows one. */
  provider: () => Promise<SourceResult & { steamAppId: number | null }>
  steam: (appId: number) => Promise<SourceResult>
  grid: (steamAppId: number | null, title: string) => Promise<SourceResult>
}

/**
 * Runs the chain (Steam → SteamGridDB → IGDB/RAWG) and returns the first
 * source's pictures. The provider is asked first only when the game has no
 * Steam id stored, since it may know one. Throws when nothing was found and a
 * source couldn't be reached, so a passing outage isn't cached for a day.
 */
export async function bannerChain(game: BannerGame, sources: BannerSources): Promise<string[]> {
  let failed = false
  let provider: (SourceResult & { steamAppId: number | null }) | null = null
  let steamAppId = game.steamAppId
  if (!steamAppId) {
    provider = await sources.provider()
    failed ||= !provider.ok
    steamAppId = provider.steamAppId
  }

  if (steamAppId) {
    const steam = await sources.steam(steamAppId)
    if (steam.images.length) return steam.images
    failed ||= !steam.ok
  }

  const grid = await sources.grid(steamAppId, game.title)
  if (grid.images.length) return grid.images
  failed ||= !grid.ok

  provider ??= await sources.provider()
  if (provider.images.length) return provider.images
  failed ||= !provider.ok

  if (failed) throw new Error('banner sources unreachable')
  return []
}
