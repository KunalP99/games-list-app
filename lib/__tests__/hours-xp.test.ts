import { describe, it, expect } from 'vitest'
import { hoursXp, typedHoursXp, XP_PER_TRACKED_HOUR, MINUTES_PER_XP } from '../hours-xp'

describe('hoursXp', () => {
  it('pays 3 XP an hour: 1 for every 20 minutes', () => {
    expect(XP_PER_TRACKED_HOUR).toBe(3)
    expect(MINUTES_PER_XP).toBe(20)
    expect(hoursXp(0, 20)).toEqual({ xp: 1, counter: 0, counted: 20 })
    expect(hoursXp(0, 60).xp).toBe(3)
  })

  it('keeps the remainder on the counter, so part-hours carry over', () => {
    expect(hoursXp(0, 59)).toEqual({ xp: 2, counter: 19, counted: 59 })
    expect(hoursXp(19, 1)).toEqual({ xp: 1, counter: 0, counted: 1 })
    expect(hoursXp(5, 10)).toEqual({ xp: 0, counter: 15, counted: 10 })
  })

  it('pays several at once for a long checkpoint', () => {
    expect(hoursXp(10, 600)).toEqual({ xp: 30, counter: 10, counted: 600 })
  })

  it('counts only what the daily cap leaves', () => {
    expect(hoursXp(0, 120, 40)).toEqual({ xp: 2, counter: 0, counted: 40 })
    expect(hoursXp(0, 120, 0)).toEqual({ xp: 0, counter: 0, counted: 0 })
    expect(hoursXp(0, 120, -5).counted).toBe(0)
    expect(hoursXp(0, 120, null).counted).toBe(120)
  })

  it('ignores negative input', () => {
    expect(hoursXp(-10, -5)).toEqual({ xp: 0, counter: 0, counted: 0 })
  })
})

describe('typedHoursXp', () => {
  it('pays 3 an hour for the hours never tracked, rounded down', () => {
    expect(typedHoursXp(60, 50)).toBe(30)
    expect(typedHoursXp(10.5, 0)).toBe(31)
    expect(typedHoursXp(0.3, 0)).toBe(0)
  })

  it('pays nothing when every hour was tracked, or there are no hours', () => {
    expect(typedHoursXp(40, 40)).toBe(0)
    expect(typedHoursXp(40, 45)).toBe(0)
    expect(typedHoursXp(null, 0)).toBe(0)
  })

  it('is exact on tenths (no floating-point shortfall)', () => {
    expect(typedHoursXp(96.3, 0)).toBe(288)
    expect(typedHoursXp(0.1 + 0.2, 0)).toBe(0)
    expect(typedHoursXp(1.1, 0.1)).toBe(3)
  })
})
