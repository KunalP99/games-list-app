// XP from play time. Pure, so the rules are unit tested here; the database
// applies the counter itself in one locked step (add_hours_xp,
// db/hours-xp.sql), with the same maths.
//
// * Tracked hours earn XP as they're played: 3 an hour, on one running
//   counter per player (part-hours carry to the next game). Every game,
//   the Main Game included. Never taken back.
// * At completion, a tracked game pays only for the hours that were never
//   tracked (typed in, or played before the tracker), at the same rate
//   (`typedHoursXp`), plus the 100% achievements bonus. A game with no
//   tracked time at all keeps the completion bands (gameCompletionXp).
// * The public edition counts at most DAILY_HOURS_CAP_PUBLIC tracked hours
//   a UK day, as for hour tickets.

/** XP per tracked hour. */
export const XP_PER_TRACKED_HOUR = 3
/** Minutes of play per 1 XP: what the counter holds. */
export const MINUTES_PER_XP = 60 / XP_PER_TRACKED_HOUR

/**
 * Adds `minutes` of tracked play to a counter of `counter` minutes. With a
 * daily cap, only `capLeft` more minutes count today. Returns the XP paid,
 * the counter after, and the minutes that counted.
 */
export function hoursXp(counter: number, minutes: number, capLeft: number | null = null) {
  const add = Math.max(0, Math.min(minutes, capLeft == null ? Infinity : Math.max(0, capLeft)))
  const total = Math.max(0, counter) + add
  return { xp: Math.floor(total / MINUTES_PER_XP), counter: total % MINUTES_PER_XP, counted: add }
}

/**
 * XP at completion for the hours on a tracked game that were never tracked:
 * 3 an hour, rounded down. The tracked hours paid as they were played.
 */
export function typedHoursXp(hoursPlayed: number | null, trackedHours: number): number {
  const typed = Math.max(0, (hoursPlayed ?? 0) - Math.max(0, trackedHours))
  return Math.floor(typed * XP_PER_TRACKED_HOUR + 1e-9)
}
