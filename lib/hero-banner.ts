import { getBannerImages, providerIdOf } from '@/lib/rawg'
import { dailyPick } from '@/lib/igdb-artworks'
import { londonDay } from '@/lib/activity'

export type HeroGameImage = {
  rawg_id: number | null
  igdb_id: number | null
  artwork_url: string | null
  cover_image_url: string | null
}

// Resolves the actual image shown on the profile / My Games banner for this
// week's hero game (lib/weekly-banner.ts picks which game): its key art
// without a logo, else a screenshot, else other artwork (getBannerImages →
// bannerPictureIds, lib/igdb-artworks.ts), rotating daily. Plain artwork comes
// after screenshots because IGDB often files logo-covered key art as plain
// artwork (Fallout 3: Game of the Year Edition).
//
// Falls back to whatever's stored when the game has no provider id (a
// free-text add) or the fetch comes back empty/fails (getBannerImages returns
// [] on failure). The fallback always has something: every candidate this is
// called with was selected because it has artwork_url or cover_image_url (see
// lib/user-stats.ts's `hasArt` filter).
export async function resolveBannerImage(game: HeroGameImage, now: Date = new Date()): Promise<string | null> {
  const id = providerIdOf(game)
  if (id != null) {
    // A different picture each day when there's more than one.
    const pick = dailyPick(await getBannerImages(id), londonDay(now.toISOString()))
    if (pick) return pick
  }
  return game.artwork_url ?? game.cover_image_url ?? null
}
