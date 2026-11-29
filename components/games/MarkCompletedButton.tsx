'use client'

import { useState, useTransition, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { markAsCompleted } from '@/app/(app)/games/actions'
import { todayIsoDate, isFutureDate } from '@/lib/dates'
import { MAX_HOURS_PLAYED } from '@/lib/game-input'

const STAR_PATH = "M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.562.562 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"

function StarPicker({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const [hover, setHover] = useState<number | null>(null)
  const display = hover ?? value ?? 0

  function resolveValue(e: React.MouseEvent<HTMLButtonElement>, star: number) {
    const rect = e.currentTarget.getBoundingClientRect()
    return e.clientX < rect.left + rect.width / 2 ? star - 0.5 : star
  }

  return (
    <div className="flex gap-0.5">
      {/* Gradient definition — references accent CSS variables so it updates live */}
      <svg width="0" height="0" className="absolute overflow-hidden">
        <defs>
          <linearGradient id="star-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgb(var(--brand-400))" />
            <stop offset="100%" stopColor="rgb(var(--brand-700))" />
          </linearGradient>
        </defs>
      </svg>

      {[1, 2, 3, 4, 5].map(star => {
        const filled = Math.min(Math.max(display - (star - 1), 0), 1)
        return (
          <button
            key={star}
            type="button"
            onMouseMove={e => setHover(resolveValue(e, star))}
            onMouseLeave={() => setHover(null)}
            onClick={e => {
              const next = resolveValue(e, star)
              onChange(next === value ? null : next)
            }}
            className="relative p-0.5 transition-transform hover:scale-110"
          >
            {/* Empty star base */}
            <svg className="w-7 h-7 text-fg-subtle" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d={STAR_PATH} />
            </svg>
            {/* Filled overlay — accent gradient, clipped to 50% for half stars */}
            {filled > 0 && (
              <svg
                className="w-7 h-7 absolute top-0.5 left-0.5"
                fill="url(#star-gradient)"
                viewBox="0 0 24 24"
                style={filled < 1 ? { clipPath: 'inset(0 50% 0 0)' } : undefined}
              >
                <path d={STAR_PATH} />
              </svg>
            )}
          </button>
        )
      })}
      {value !== null && (
        <span className="ml-1.5 text-sm text-fg-muted self-center">{value}/5</span>
      )}
    </div>
  )
}

const inputClass = 'w-full px-3 py-2 border border-edge-input rounded-lg text-sm text-fg-base placeholder-fg-subtle focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent bg-surface-input'

export type CompletionDetails = {
  hours: number | null
  rating: number | null
  achievementProgress: number | null
  completionDate: string
  review: string | null
  isFavourite: boolean
}

/**
 * The "Mark as Completed" form, on its own so the card button, the detail-page
 * button and the games list's quick-actions menu all open the same thing.
 * Render it only while open: it starts fresh each time it mounts.
 */
export function CompleteGameModal({
  initialFavourite = false,
  initialHours = null,
  initialAchievementProgress = null,
  onCancel,
  onConfirm,
}: {
  initialFavourite?: boolean
  /** The game's hours so far (tracked or typed), filled in to start with. */
  initialHours?: number | null
  initialAchievementProgress?: number | null
  onCancel: () => void
  onConfirm: (details: CompletionDetails) => void
}) {
  const [mounted, setMounted] = useState(false)
  const [hours, setHours] = useState(initialHours ? String(initialHours) : '')
  const [rating, setRating] = useState<number | null>(null)
  const [achievementProgress, setAchievementProgress] = useState(initialAchievementProgress != null ? String(initialAchievementProgress) : '')
  const [completionDate, setCompletionDate] = useState(() => todayIsoDate())
  const [review, setReview] = useState('')
  const [isFavourite, setIsFavourite] = useState(initialFavourite)
  const [dateError, setDateError] = useState<string | null>(null)

  useEffect(() => { setMounted(true) }, [])

  function handleConfirm() {
    // A game can't be completed in the future — checked here too, not just
    // via the date picker's own max, since that's trivial to type past.
    if (isFutureDate(completionDate)) {
      setDateError("Completion date can't be in the future.")
      return
    }
    setDateError(null)
    onConfirm({
      hours: hours ? Number(hours) : null,
      rating,
      achievementProgress: achievementProgress ? Number(achievementProgress) : null,
      completionDate,
      review: review.trim() || null,
      isFavourite,
    })
  }

  if (!mounted) return null
  return createPortal(
    // Stops clicks reaching a card link this was opened from (React events
    // bubble through portals to their React parents).
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative w-full max-w-md max-h-[calc(100vh-2rem)] overflow-y-auto bg-surface-base border border-edge-base rounded-2xl shadow-2xl p-6 space-y-5">

        <div>
          <h2 className="text-lg font-semibold text-fg-base">Mark as Completed</h2>
          <p className="text-sm text-fg-muted mt-0.5">All fields are optional — fill in what you know.</p>
        </div>

        {/* Favourite */}
        <button
          type="button"
          onClick={() => setIsFavourite(f => !f)}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
            isFavourite
              ? 'bg-amber-50 border-amber-300 text-amber-700 dark:bg-amber-900/30 dark:border-amber-700 dark:text-amber-300'
              : 'border-edge-base text-fg-muted hover:border-edge-input hover:text-fg-secondary'
          }`}
        >
          <span>★</span> Favourite
        </button>

        <div>
          <label className="block text-sm font-medium text-fg-secondary mb-2">Rating</label>
          <StarPicker value={rating} onChange={setRating} />
        </div>

        <div>
          <label className="block text-sm font-medium text-fg-secondary mb-1">Hours Played</label>
          <input
            type="number"
            min="0"
            max={MAX_HOURS_PLAYED}
            step="0.5"
            value={hours}
            onChange={e => setHours(e.target.value)}
            placeholder="e.g. 25"
            className={inputClass}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-fg-secondary mb-1">Achievement Progress</label>
          <div className="relative">
            <input
              type="number"
              min="0"
              max="100"
              value={achievementProgress}
              onChange={e => setAchievementProgress(e.target.value)}
              placeholder="0–100"
              className={`${inputClass} pr-8`}
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-fg-muted pointer-events-none">%</span>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-fg-secondary mb-1">Date Completed</label>
          <input
            type="date"
            value={completionDate}
            max={todayIsoDate()}
            onChange={e => { setCompletionDate(e.target.value); setDateError(null) }}
            className={inputClass}
          />
          {dateError && <p className="mt-1 text-sm text-red-600">{dateError}</p>}
        </div>

        <div>
          <label className="block text-sm font-medium text-fg-secondary mb-1">Review</label>
          <textarea
            rows={3}
            value={review}
            onChange={e => setReview(e.target.value)}
            placeholder="What did you think?"
            className={inputClass}
          />
        </div>

        <div className="flex justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-fg-secondary hover:text-fg-base border border-edge-base rounded-lg hover:bg-surface-hover transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="px-4 py-2 bg-emerald-600 text-white text-sm font-medium rounded-lg hover:bg-emerald-700 transition-colors"
          >
            Mark as Completed
          </button>
        </div>

      </div>
    </div>,
    document.body,
  )
}

export default function MarkCompletedButton({
  gameId,
  variant = 'card',
  initialFavourite = false,
  initialHours = null,
  initialAchievementProgress = null,
}: {
  gameId: string
  initialHours?: number | null
  initialAchievementProgress?: number | null
  variant?: 'card' | 'detail'
  /** The game's current is_favourite, so the toggle reflects reality rather
   *  than always starting unchecked — a "playing" game can already be
   *  favourited from the edit form before it's ever completed. */
  initialFavourite?: boolean
}) {
  const [pending, startTransition] = useTransition()
  const [showModal, setShowModal] = useState(false)

  function handleOpen(e: React.MouseEvent) {
    // On a card this sits inside the card's link.
    e.preventDefault()
    e.stopPropagation()
    setShowModal(true)
  }

  function handleConfirm(details: CompletionDetails) {
    setShowModal(false)
    startTransition(async () => {
      await markAsCompleted(gameId, details)
    })
  }

  return (
    <>
      {variant === 'detail' ? (
        <button
          onClick={handleOpen}
          disabled={pending}
          className="px-3 py-1.5 bg-emerald-600 text-white text-sm font-medium rounded-lg hover:bg-emerald-700 disabled:opacity-50 transition-colors"
        >
          {pending ? 'Saving…' : '✓ Mark as Completed'}
        </button>
      ) : (
        <button
          onClick={handleOpen}
          disabled={pending}
          // Never wraps or shrinks: on a narrow card a two-line button made
          // that card taller than its neighbours.
          className="shrink-0 whitespace-nowrap text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-0.5 hover:bg-emerald-100 disabled:opacity-50 transition-colors dark:bg-emerald-900/40 dark:border-emerald-700 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
        >
          {pending ? '…' : 'Mark Complete'}
        </button>
      )}

      {showModal && (
        <CompleteGameModal
          initialFavourite={initialFavourite}
          initialHours={initialHours}
          initialAchievementProgress={initialAchievementProgress}
          onCancel={() => setShowModal(false)}
          onConfirm={handleConfirm}
        />
      )}
    </>
  )
}
