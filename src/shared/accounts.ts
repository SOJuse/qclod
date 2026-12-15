// Учётки: профили Claude Code (CLAUDE_CONFIG_DIR) — что окно знает о них.

import type { LimitWindow } from './types'

/** «Основная» — обычная папка Claude Code (~/.claude или CLAUDE_CONFIG_DIR самого Qclod). */
export const MAIN_ACCOUNT_ID = 'main'
export const MAIN_ACCOUNT_NAME = 'Основная'

/** At most this long, an account's name. */
export const ACCOUNT_NAME_MAX = 40

export interface AccountView {
  id: string
  name: string
  main: boolean
  /** `claude auth status` под этим профилем: null — ещё не спрашивали или не удалось узнать. */
  loggedIn: boolean | null
  email?: string
  plan?: string
  /** Лимит учётки кончился и сбросится в это время (ms с эпохи); прошедшее время не приходит. */
  limitedUntil?: number
  /** Окна лимитов, какими их последний раз видел чат этой учётки. */
  limits?: { fiveHour: LimitWindow | null; sevenDay: LimitWindow | null }
  /** Чат перешёл на неё при лимите, а она не ответила: почему. При лимите такую пропускаем. */
  problem?: string
}

export interface AccountsView {
  /** В порядке переключения при лимите; «Основная» тоже на своём месте. */
  accounts: AccountView[]
  /** Учётка нового чата. */
  defaultId: string
  /** «При лимите переключаться на следующую учётку». */
  switchOnLimit: boolean
}

export const EMPTY_ACCOUNTS: AccountsView = Object.freeze({
  accounts: [{ id: MAIN_ACCOUNT_ID, name: MAIN_ACCOUNT_NAME, main: true, loggedIn: null }],
  defaultId: MAIN_ACCOUNT_ID,
  switchOnLimit: false
}) as AccountsView

/** The login's progress for one account, as the window hears it (ServerLoginView's shape). */
export interface AccountLoginProgress {
  accountId: string
  url?: string
  state: 'starting' | 'waitingCode' | 'checking' | 'done' | 'failed'
  email?: string
  error?: string
}

/** The tab's account: absent means «Основная». */
export function accountOf(tab: { accountId?: string; server?: unknown }): string {
  return tab.accountId ?? MAIN_ACCOUNT_ID
}

/** An account's name by id; an unknown one (deleted meanwhile) is «Основная». */
export function accountName(view: AccountsView, id: string | undefined): string {
  const found = view.accounts.find((a) => a.id === (id ?? MAIN_ACCOUNT_ID))
  return found?.name ?? MAIN_ACCOUNT_NAME
}

export const ACCOUNT_TEXTS = {
  switched: (name: string) => `Чат переведён на учётку «${name}».`,
  fresh: (name: string) =>
    `Разговор продолжится с начала под учёткой «${name}»: прошлую переписку перенести не удалось.`,
  limitSwitched: (from: string, to: string) => `Лимит учётки «${from}» — переключились на «${to}».`,
  /** `reason` — с маленькой буквы и без точки (core/autonomy/texts.ts SWITCH_PROBE_TEXTS). */
  probeFailedNext: (name: string, reason: string) =>
    `Учётка «${name}» не ответила после переключения: ${reason}. Пробую следующую.`,
  probeFailedLast: (name: string, reason: string) => `Учётка «${name}» не ответила после переключения: ${reason}.`,
  backToLimited: (name: string) => `Других учёток нет — жду сброса лимита «${name}».`,
  /** Строка в настройках у учётки, которая не ответила. */
  problem: (reason: string) => `Не ответила после переключения: ${reason}`
} as const
