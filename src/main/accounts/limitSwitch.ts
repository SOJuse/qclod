// Учётки: переход чата на другую учётку при лимите — выбор, проверка входа, откат, если она не ответила.
import { LIMIT_FALLBACK_MS } from '../../core/autonomy'
import { ACCOUNT_TEXTS } from '../../shared/accounts'
import type { TabId } from '../../shared/types'
import type { AccountService } from './AccountService'

export interface LimitSwitchDeps {
  accounts: Pick<
    AccountService,
    'switchOnLimit' | 'nextFor' | 'markLimited' | 'markBroken' | 'clearBroken' | 'refresh' | 'nameOf' | 'has' | 'view'
  >
  tabs: {
    accountOf(id: TabId): string
    switchAccount(id: TabId, accountId: string, opts: { auto: true }): Promise<'resumed' | 'fresh' | false>
    notice(id: TabId, text: string, tone: 'info' | 'error'): void
  }
  /** Before the chat's process is closed for the move (open permission questions go). */
  beforeSwitch?: (id: TabId) => void
  /** A line for qclod.log (scope 'accounts'): ids and reasons, never a message's text. */
  log: (message: string) => void
  now?: () => number
}

/** What the autonomy host asks of the accounts at a limit (AutonomyHostDeps.accounts). */
export interface LimitSwitch {
  canSwitch(id: TabId, limit: { resetsAt: number | null; weekly: boolean }): boolean
  switchAtLimit(id: TabId, wanted?: () => boolean): Promise<boolean>
  switchFailed(id: TabId, reason: string, wait: () => void, wanted?: () => boolean): Promise<void>
  switchSettled(id: TabId): void
}

export function createLimitSwitch(deps: LimitSwitchDeps): LimitSwitch {
  const { accounts, tabs, log } = deps
  const now = (): number => (deps.now ?? Date.now)()
  /** The account whose limit a moved chat is carrying on from: where it goes back when nobody else answers. */
  const origin = new Map<TabId, string>()

  /**
   * The next account after `from` that is in fact logged in. The list's word
   * is from the app's start or the last login and may be stale, so each
   * candidate is asked anew; one that turns out logged out is passed over.
   */
  async function pick(tab: TabId, from: string): Promise<string | null> {
    for (let left = accounts.view().accounts.length; left > 0; left--) {
      const to = accounts.nextFor(from)
      if (!to) break
      await accounts.refresh(to)
      const loggedIn = accounts.view().accounts.find((a) => a.id === to)?.loggedIn ?? null
      log(`вкладка ${tab}: кандидат ${to} после ${from}; проверка входа: ${loggedIn === true ? 'вошёл' : loggedIn === false ? 'не вошёл' : 'неизвестно'}`)
      if (loggedIn === true) return to
    }
    log(`вкладка ${tab}: после ${from} переключаться некуда`)
    return null
  }

  async function move(tab: TabId, from: string, to: string): Promise<boolean> {
    deps.beforeSwitch?.(tab)
    const outcome = await tabs.switchAccount(tab, to, { auto: true })
    log(`вкладка ${tab}: переключение ${from} → ${to}: ${outcome === false ? 'не состоялось' : outcome}`)
    return outcome !== false
  }

  return {
    canSwitch(tab, limit) {
      const from = tabs.accountOf(tab)
      accounts.markLimited(from, limit.resetsAt ?? now() + LIMIT_FALLBACK_MS)
      const can = accounts.switchOnLimit && accounts.nextFor(from) !== null
      const reset = limit.resetsAt === null ? 'неизвестен' : new Date(limit.resetsAt).toISOString()
      const why = can ? 'переключаться' : accounts.switchOnLimit ? 'ждать сброса (другой учётки нет)' : 'ждать сброса (переключение выключено)'
      log(`вкладка ${tab}: лимит учётки ${from}${limit.weekly ? ' (недельный)' : ''}, сброс ${reset}; решение: ${why}`)
      return can
    },

    async switchAtLimit(tab, wanted = () => true) {
      const from = tabs.accountOf(tab)
      const to = await pick(tab, from)
      if (!to) return false
      // The person took the chat over while the candidate was being asked.
      if (!wanted()) {
        log(`вкладка ${tab}: переключение отменено — человек вмешался`)
        return false
      }
      origin.set(tab, from)
      tabs.notice(tab, ACCOUNT_TEXTS.limitSwitched(accounts.nameOf(from), accounts.nameOf(to)), 'info')
      return move(tab, from, to)
    },

    async switchFailed(tab, reason, wait, wanted = () => true) {
      const at = tabs.accountOf(tab)
      const home = origin.get(tab)
      accounts.markBroken(at, reason)
      log(`вкладка ${tab}: учётка ${at} не ответила после переключения: ${reason}`)
      const to = await pick(tab, at)
      if (!wanted()) {
        log(`вкладка ${tab}: дальше не переключаемся — человек вмешался`)
        return
      }
      if (to) {
        tabs.notice(tab, ACCOUNT_TEXTS.probeFailedNext(accounts.nameOf(at), reason), 'info')
        if (await move(tab, at, to)) return
        // The move did not happen: the first limit is waited out where the chat is.
        wait()
        return
      }
      tabs.notice(tab, ACCOUNT_TEXTS.probeFailedLast(accounts.nameOf(at), reason), 'error')
      // First the core starts waiting out the first limit — then the chat goes
      // back: its new process must not be told «продолжай» into a spent account.
      wait()
      origin.delete(tab)
      if (home === undefined || home === at || !accounts.has(home)) {
        log(`вкладка ${tab}: других учёток нет, чат остаётся на ${at}`)
        return
      }
      tabs.notice(tab, ACCOUNT_TEXTS.backToLimited(accounts.nameOf(home)), 'info')
      log(`вкладка ${tab}: других учёток нет — назад на ${home}, ждём сброса лимита`)
      await move(tab, at, home)
    },

    switchSettled(tab) {
      const at = tabs.accountOf(tab)
      origin.delete(tab)
      accounts.clearBroken(at)
      log(`вкладка ${tab}: учётка ${at} ответила после переключения`)
    }
  }
}
