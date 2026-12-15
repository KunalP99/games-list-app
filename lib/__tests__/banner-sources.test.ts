import { describe, it, expect, vi } from 'vitest'
import { bannerChain, exactGridGame, pickGridHeroes, steamHeroUrl, GRID_HEROES_MAX, type BannerSources } from '../banner-sources'

describe('steamHeroUrl', () => {
  it('builds the CDN url from the store asset format', () => {
    expect(steamHeroUrl({ asset_url_format: 'steam/apps/22370/${FILENAME}?t=1', library_hero: 'library_hero.jpg' }))
      .toBe('https://shared.steamstatic.com/store_item_assets/steam/apps/22370/library_hero.jpg?t=1')
  })

  it('prefers the 2x hero, hashed folders included', () => {
    expect(steamHeroUrl({ asset_url_format: 'steam/apps/1/${FILENAME}', library_hero: 'library_hero.jpg', library_hero_2x: 'abc/library_hero_2x.jpg' }))
      .toBe('https://shared.steamstatic.com/store_item_assets/steam/apps/1/abc/library_hero_2x.jpg')
  })

  it('is null without a hero or a usable format', () => {
    expect(steamHeroUrl({ asset_url_format: 'steam/apps/1/${FILENAME}' })).toBeNull()
    expect(steamHeroUrl({ library_hero: 'library_hero.jpg' })).toBeNull()
    expect(steamHeroUrl({ asset_url_format: 'no-placeholder', library_hero: 'x.jpg' })).toBeNull()
    expect(steamHeroUrl(undefined)).toBeNull()
  })
})

describe('pickGridHeroes', () => {
  const hero = (over: Record<string, unknown> = {}) => ({ url: 'https://cdn.example/a.png', score: 0, style: 'alternate', width: 1920, ...over })

  it('sorts by score and keeps only usable pictures', () => {
    expect(pickGridHeroes([
      hero({ url: 'https://cdn.example/low.png', score: 1 }),
      hero({ url: 'https://cdn.example/high.png', score: 5 }),
      hero({ url: 'https://cdn.example/blur.png', style: 'blurred', score: 9 }),
      hero({ url: 'https://cdn.example/small.png', width: 1000, score: 9 }),
      hero({ url: 'https://cdn.example/nsfw.png', nsfw: true, score: 9 }),
      hero({ url: 'https://cdn.example/joke.png', humor: true, score: 9 }),
      hero({ url: 'https://cdn.example/moving.webm', score: 9 }),
      hero({ url: 'http://insecure.example/a.png', score: 9 }),
      hero({ url: 42 }),
    ])).toEqual(['https://cdn.example/high.png', 'https://cdn.example/low.png'])
  })

  it(`keeps at most ${GRID_HEROES_MAX}`, () => {
    const many = Array.from({ length: 9 }, (_, i) => hero({ url: `https://cdn.example/${i}.png`, score: i }))
    expect(pickGridHeroes(many)).toHaveLength(GRID_HEROES_MAX)
  })

  it('ignores a body that is not a list', () => {
    expect(pickGridHeroes(null)).toEqual([])
    expect(pickGridHeroes({ data: [] })).toEqual([])
  })
})

describe('exactGridGame', () => {
  it('matches the title ignoring case and punctuation', () => {
    expect(exactGridGame([{ id: 1, name: 'Hades II' }, { id: 2, name: 'Hades' }], 'hades')).toBe(2)
    expect(exactGridGame([{ id: 3, name: 'Baldur’s Gate 3' }], "Baldur's Gate 3")).toBe(3)
  })

  it('is null for a near miss or bad data', () => {
    expect(exactGridGame([{ id: 1, name: 'Hades II' }], 'Hades')).toBeNull()
    expect(exactGridGame(null, 'Hades')).toBeNull()
    expect(exactGridGame([{ name: 'Hades' }], 'Hades')).toBeNull()
  })
})

describe('bannerChain', () => {
  const ok = (images: string[]) => ({ ok: true, images })
  const down = { ok: false, images: [] }
  const sources = (over: Partial<BannerSources> = {}): BannerSources => ({
    provider: vi.fn(async () => ({ ...ok(['igdb.jpg']), steamAppId: null })),
    steam: vi.fn(async () => ok(['steam.jpg'])),
    grid: vi.fn(async () => ok(['grid.jpg'])),
    ...over,
  })

  it('uses Steam first and asks nothing else when the game has a Steam id', async () => {
    const s = sources()
    expect(await bannerChain({ title: 'X', steamAppId: 10 }, s)).toEqual(['steam.jpg'])
    expect(s.provider).not.toHaveBeenCalled()
    expect(s.grid).not.toHaveBeenCalled()
  })

  it('gets the Steam id from the provider when the game has none', async () => {
    const s = sources({ provider: vi.fn(async () => ({ ...ok(['igdb.jpg']), steamAppId: 22 })) })
    expect(await bannerChain({ title: 'X', steamAppId: null }, s)).toEqual(['steam.jpg'])
    expect(s.steam).toHaveBeenCalledWith(22)
  })

  it('falls through to SteamGridDB, then the provider', async () => {
    expect(await bannerChain({ title: 'X', steamAppId: 10 }, sources({ steam: async () => ok([]) }))).toEqual(['grid.jpg'])
    const s = sources({ steam: async () => ok([]), grid: async () => ok([]) })
    expect(await bannerChain({ title: 'X', steamAppId: 10 }, s)).toEqual(['igdb.jpg'])
    expect(s.provider).toHaveBeenCalledTimes(1)
  })

  it('asks the provider once even when it was asked for the Steam id', async () => {
    const s = sources({ grid: async () => ok([]) })
    expect(await bannerChain({ title: 'X', steamAppId: null }, s)).toEqual(['igdb.jpg'])
    expect(s.steam).not.toHaveBeenCalled()
    expect(s.provider).toHaveBeenCalledTimes(1)
  })

  it('returns an empty list when every source answered with nothing', async () => {
    expect(await bannerChain({ title: 'X', steamAppId: 10 }, sources({
      steam: async () => ok([]), grid: async () => ok([]), provider: async () => ({ ...ok([]), steamAppId: null }),
    }))).toEqual([])
  })

  it('throws (so nothing is cached) when nothing was found and a source was down', async () => {
    await expect(bannerChain({ title: 'X', steamAppId: 10 }, sources({
      steam: async () => down, grid: async () => ok([]), provider: async () => ({ ...ok([]), steamAppId: null }),
    }))).rejects.toThrow()
  })

  it('still uses a later source when an earlier one was down', async () => {
    expect(await bannerChain({ title: 'X', steamAppId: 10 }, sources({ steam: async () => down }))).toEqual(['grid.jpg'])
  })
})
