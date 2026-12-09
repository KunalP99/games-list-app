// Pure: which IGDB artworks are pictures (lib/igdb.ts uses it for banners,
// card and store images and the form's image chooser).

// IGDB labels every artwork (`artwork_type`, the `artwork_types` endpoint).
// Only these are pictures; the rest are logos (5 white, 6 black, 7 colour,
// 13 historical), key art with the logo printed on it (3), covers (9, 10,
// 11), icons (12, 14) and infographics (8). Logos made a banner of nothing but
// the game's title text (Cyberpunk 2077's is an 8,334px-wide white logo, so
// "largest" picked it). Best first: key art without a logo (2), then plain
// artwork (1), historical artwork (15), concept art (4). Older artworks with
// no type count as plain artwork.
const PICTURE_ARTWORK_RANK: Record<number, number> = { 2: 0, 1: 1, 15: 2, 4: 3 }

export type IgdbArtwork = { image_id?: string; width?: number; height?: number; artwork_type?: number; alpha_channel?: boolean }
/** The artwork fields the picture filter needs, for a games query (`artworks.<field>`). */
export const ARTWORK_FIELDS = 'artworks.image_id, artworks.width, artworks.height, artworks.artwork_type, artworks.alpha_channel'

/**
 * A game's artworks that are actual pictures, within an aspect range, best
 * type first and then the largest: no logos, covers, icons or infographics,
 * and nothing with a transparent background (logos and cut-outs). Pure.
 */
export function pictureArtworks<T extends IgdbArtwork>(artworks: T[] | undefined, minRatio = 1.3, maxRatio = Infinity): T[] {
  const rank = (a: T) => PICTURE_ARTWORK_RANK[a.artwork_type ?? 1]
  return (artworks ?? [])
    .filter(a => a.image_id && a.width && a.height && !a.alpha_channel && rank(a) !== undefined)
    .filter(a => a.width! / a.height! >= minRatio && a.width! / a.height! <= maxRatio)
    .sort((a, b) => rank(a) - rank(b) || (b.width! * b.height!) - (a.width! * a.height!))
}

/**
 * The pictures a banner rotates through: every artwork in the best picture
 * category the game has (all its key art without a logo, else all its plain
 * artwork, and so on), largest first. One picture in that category means no
 * rotation: just that one. Pure.
 */
export function bestCategory<T extends IgdbArtwork>(artworks: T[] | undefined): T[] {
  const pictures = pictureArtworks(artworks)
  if (pictures.length === 0) return []
  const best = PICTURE_ARTWORK_RANK[pictures[0].artwork_type ?? 1]
  return pictures.filter(a => PICTURE_ARTWORK_RANK[a.artwork_type ?? 1] === best)
}

/** IGDB's "key art without a logo" type: the only artwork labelled text-free. */
const KEY_ART_NO_LOGO = 2

/**
 * What a banner rotates through: the game's key art without a logo, else its
 * screenshots, else its best other artwork (bestCategory). Plain artwork
 * (type 1, and older untyped uploads) comes after screenshots because IGDB
 * often files the title-and-logo key art there: Fallout 3: Game of the Year
 * Edition's only artwork is a type 1 with "Fallout 3" across it. Screenshots
 * never carry a logo. Pure; returns image ids.
 */
export function bannerPictureIds(artworks: IgdbArtwork[] | undefined, screenshots: { image_id?: string }[] | undefined): { kind: 'artwork' | 'screenshot'; id: string }[] {
  const keyArt = pictureArtworks(artworks).filter(a => a.artwork_type === KEY_ART_NO_LOGO)
  if (keyArt.length > 0) return keyArt.map(a => ({ kind: 'artwork' as const, id: a.image_id! }))
  const shots = (screenshots ?? []).filter(s => s.image_id)
  if (shots.length > 0) return shots.map(s => ({ kind: 'screenshot' as const, id: s.image_id! }))
  return bestCategory(artworks).map(a => ({ kind: 'artwork' as const, id: a.image_id! }))
}

/**
 * Today's pick from a list: a different one each UK day, in order, the same
 * for everyone (so a profile shows the same banner to all its visitors that
 * day). `day` is a London day key ("2026-11-27"). Pure.
 */
export function dailyPick<T>(items: readonly T[], day: string): T | undefined {
  if (items.length === 0) return undefined
  const dayNumber = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000)
  return items[((dayNumber % items.length) + items.length) % items.length]
}
