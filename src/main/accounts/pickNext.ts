// Учётки: на какую перейти, когда у этой кончился лимит.
import type { LimitWindow } from '../../shared/types'

export interface Candidate {
  id: string
  /** Вошли ли под этой учёткой: null — неизвестно, такую не берём. */
  loggedIn: boolean | null
  /** До этого времени (ms) у учётки исчерпан лимит. */
  limitedUntil?: number
  /** Последние окна лимитов учётки, если какой-то её чат их видел. */
  limits?: { fiveHour: LimitWindow | null; sevenDay: LimitWindow | null }
  /** Чат уже переходил на неё при лимите, и она не ответила: такую не берём. */
  broken?: boolean
}

/** A window seen full and not reset yet. */
function windowFull(w: LimitWindow | null | undefined, now: number): boolean {
  return w !== null && w !== undefined && w.utilization >= 1 && w.resetsAt * 1000 > now
}

/** The account cannot take work now: its limit was hit and has not reset, or its windows are full. */
export function exhausted(c: Candidate, now: number): boolean {
  if (c.limitedUntil !== undefined && c.limitedUntil > now) return true
  return windowFull(c.limits?.fiveHour, now) || windowFull(c.limits?.sevenDay, now)
}

/**
 * The next account after `currentId`, in the list's order and round it:
 * logged in, and with nothing known against its limit. Null when there is
 * none — then the chat waits out the reset, as it did before accounts.
 */
export function nextAccount(list: readonly Candidate[], currentId: string, now: number): string | null {
  const at = list.findIndex((c) => c.id === currentId)
  for (let step = 1; step <= list.length; step++) {
    const c = list[(at + step) % list.length]
    if (!c || c.id === currentId) continue
    if (c.loggedIn !== true || c.broken === true || exhausted(c, now)) continue
    return c.id
  }
  return null
}
