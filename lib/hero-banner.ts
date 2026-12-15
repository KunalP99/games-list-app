import { unstable_cache } from 'next/cache'
import { getBannerImages, providerIdOf, METADATA_PROVIDER } from '@/lib/rawg'
import { dailyPick } from '@/lib/igdb-artworks'
import { londonDay } from '@/lib/activity'
import { bannerChain, getGridHeroes, getSteamHero } from '@/lib/banner-sources'

export type HeroGameImage = {
  title: string
  rawg_id: number | null
  igdb_id: number | null
  steam_appid: number | null
  artwork_url: string | null
  cover_image_url: string | null
}

// A game's banner pictures from the chain in lib/banner-sources.ts (Steam's
// library hero → SteamGridDB heroes → IGDB/RAWG), cached a day per game so
// most page views call no outside service. A lookup where nothing was found
// because a source was down throws, so it isn't cached and the next view
// tries again.
const cachedBannerImages = unstable_cache(
  async (providerId: number | null, steamAppId: number | null, title: string): Promise<string[]> =>
    bannerChain({ title, steamAppId }, {
      provider: async () => {
        if (providerId == null) return { ok: true, images: [], steamAppId: null }
        if (METADATA_PROVIDER === 'igdb') return (await import('./igdb')).getBannerData(providerId)
        return { ok: true, images: await getBannerImages(providerId), steamAppId: null }
      },
      steam: getSteamHero,
      grid: getGridHeroes,
    }),
  ['banner-images-v1'],
  { revalidate: 86_400 },
)

// Resolves the actual image shown on the profile / My Games banner for this
// week's hero game (lib/weekly-banner.ts picks which game), rotating daily
// when a source gives more than one.
//
// Falls back to whatever's stored when nothing is found or every source
// failed. The fallback always has something: every candidate this is called
// with was selected because it has artwork_url or cover_image_url (see
// lib/user-stats.ts's `hasArt` filter).
export async function resolveBannerImage(game: HeroGameImage, now: Date = new Date()): Promise<string | null> {
  try {
    const images = await cachedBannerImages(providerIdOf(game), game.steam_appid ?? null, game.title)
    const pick = dailyPick(images, londonDay(now.toISOString()))
    if (pick) return pick
  } catch {
    // A source was unreachable; the stored picture will do for this view.
  }
  return game.artwork_url ?? game.cover_image_url ?? null
}
