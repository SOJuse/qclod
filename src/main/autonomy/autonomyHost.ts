import { AutonomyCore, CONTINUE_TEXT, noticeText, SWITCH_PROBE_TEXTS } from '../../core/autonomy'
import type { AutonomyClock, AutonomyCommand, AutonomyEvent, AutonomyInput } from '../../core/autonomy'
import { NO_AUTONOMY, type AutonomyView, type SessionStatus, type TabAutonomyRecord, type TabId, type TabServer } from '../../shared/types'
import type { AgentSession } from '../agent/AgentSession'
import type { AgentSessionManager } from '../agent/AgentSessionManager'
import { classifyStartFailure } from '../agent/startFailure'
import type { AutonomyHooks, TabController } from '../tabs/TabController'
import { awakeNeeded } from '../system/keepAwake'

export interface AutonomyHostDeps {
  controller: Pick<TabController, 'list' | 'revive' | 'notice' | 'setAutonomyRecord'>
  manager: Pick<AgentSessionManager, 'get'>
  /** Minutes of the question timer, in ms; read when a card opens. */
  autoAnswerMs: () => number
  /** Something the person should hear of even with the window unfocused. */
  alert: (tabId: TabId, text: string) => void
  /** Whether the machine has to stay awake: an agent works or waits, or a limit is waited out. */
  onAwakeChange: (needed: boolean) => void
  clock?: AutonomyClock
  random?: () => number
  /**
   * Учётки: at a limit, whether the tab can move to another account (the
   * account's reset is remembered either way), and the move itself — false
   * when it did not happen.
   */
  accounts?: {
    canSwitch(id: TabId, limit: { resetsAt: number | null; weekly: boolean }): boolean
    /** wanted — false once the person has taken the chat over meanwhile: then no move. */
    switchAtLimit(id: TabId, wanted: () => boolean): Promise<boolean>
    /**
     * The account the chat was moved to did not take the work (`reason`, for
     * the ribbon): on to the next one, or — with none — `wait()` and back to
     * the account whose limit is waited out. `wait` makes the core wait
     * instead of carrying on; it must be called before the chat is moved back.
     * Absent — the limit is simply waited out where the chat is.
     */
    switchFailed?(id: TabId, reason: string, wait: () => void, wanted: () => boolean): Promise<void>
    /** The moved chat's first turn under the new account went through. */
    switchSettled?(id: TabId): void
  }
}

interface Entry {
  core: AutonomyCore
  session: AgentSession | null
  /** Listeners on the current session; dropped when it is replaced. */
  unsubscribe: Array<() => void>
  status: SessionStatus
  view: AutonomyView
}

const realClock: AutonomyClock = {
  now: () => Date.now(),
  setTimer: (ms, fire) => {
    const timer = setTimeout(fire, ms)
    timer.unref?.()
    return () => clearTimeout(timer)
  }
}

/** A process's last words as the tail of a ribbon line: one line, not long, no full stop. */
function briefReason(error: string): string {
  const line = error.replace(/\s+/g, ' ').trim().replace(/[.!…]+$/, '')
  return line.length > 160 ? `${line.slice(0, 160)}…` : line
}

const ERROR_NOTICES: ReadonlySet<string> = new Set(['crashGaveUp', 'limitGaveUp', 'remoteGaveUp'])

/**
 * One AutonomyCore per tab, in the main process (decision 1): the core outlives
 * every process restart, so «3 падения за 10 минут» counts across them. The
 * host is the core's hands — it feeds it the session's inputs and turns its
 * commands into calls on the session and the controller.
 */
export class AutonomyHost implements AutonomyHooks {
  private readonly entries = new Map<TabId, Entry>()
  /** After a quit has begun the cores hear nothing and write nothing: a session going down is no event. */
  private frozen = false

  constructor(private readonly deps: AutonomyHostDeps) {}

  // ----------------------------------------------------------- the hooks

  tabAdded(id: TabId, record: TabAutonomyRecord | undefined, server?: TabServer): void {
    // A server chat's core lives in its relay (сверка F5): no second one here.
    if (this.entries.has(id) || server) return
    const entry: Entry = {
      core: null as unknown as AutonomyCore,
      session: null,
      unsubscribe: [],
      status: 'stopped',
      view: NO_AUTONOMY
    }
    entry.core = new AutonomyCore({
      clock: this.deps.clock ?? realClock,
      random: this.deps.random ?? Math.random,
      autoAnswerMs: this.deps.autoAnswerMs,
      ...(record ? { record } : {}),
      ...(this.deps.accounts
        ? { canSwitchAccount: (limit: { resetsAt: number | null; weekly: boolean }) => this.deps.accounts!.canSwitch(id, limit) }
        : {}),
      emit: (out) => {
        if (this.frozen || this.entries.get(id) !== entry) return
        if (out.to === 'session') this.run(id, out.command)
        else this.event(id, entry, out.event)
      }
    })
    this.entries.set(id, entry)
  }

  tabClosed(id: TabId): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.detach(entry)
    entry.core.dispose()
    this.refreshAwake()
  }

  sessionAdopted(id: TabId, session: AgentSession): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.detach(entry)
    entry.session = session
    entry.status = session.status
    const current = (): boolean => !this.frozen && this.deps.manager.get(id) === session
    const feed = (input: AutonomyInput): void => {
      // A closed session's cards close too: the manager forgets it before it
      // is disposed, and the waits it cancels then must still leave the core.
      const closing = input.type === 'waitClosed' && !this.frozen && this.entries.get(id) === entry
      if (current() || closing) entry.core.handle(input)
    }
    let last: SessionStatus = session.status
    entry.unsubscribe.push(
      session.onAutonomyInput(feed),
      session.onRemote((info) => feed({ type: 'remote', info })),
      session.onStatus((status) => {
        if (!current()) return
        const was = last
        last = status
        entry.status = status
        // A process that introduced itself and then died. One that never did is
        // the controller's (recoverFromDeadSession); the core does not hear of it.
        if (status === 'error' && was !== 'error' && session.launched && session.sessionId !== null) {
          const cause = classifyStartFailure(session.error ?? '') === 'not-logged-in' ? 'login' : 'crash'
          entry.core.handle({ type: 'processDied', cause })
        }
        this.refreshAwake()
      })
    )
    entry.core.handle({ type: 'mode', mode: session.panelSnapshot().data.permissionMode })
    session.setAutonomyView(entry.core.view)
    this.refreshAwake()
  }

  sessionUp(id: TabId, session: AgentSession, carried: number, clean = false): void {
    const entry = this.entries.get(id)
    if (!entry || this.frozen || this.deps.manager.get(id) !== session) return
    // A session starts in the mode of its tab without saying so (it is told only of changes): read now.
    entry.core.handle({ type: 'mode', mode: session.panelSnapshot().data.permissionMode })
    entry.core.handle({ type: 'processUp', carried, ...(clean ? { clean } : {}) })
  }

  /** A message of the person's that no session has heard yet (held while the session is swapped). */
  personActed(id: TabId): void {
    if (this.frozen) return
    this.entries.get(id)?.core.handle({ type: 'personActed' })
  }

  /**
   * Учётки: the tab's process died before it introduced itself. True when the
   * chat had just been moved to another account at a limit — then the death
   * is that account's failure and the core's to handle (the next account, or
   * back to the first one's limit): the controller leaves the tab alone.
   */
  switchDied(id: TabId, error: string): boolean {
    const entry = this.entries.get(id)
    if (this.frozen || !entry || !entry.core.switchPending) return false
    const reason =
      classifyStartFailure(error) === 'not-logged-in' ? SWITCH_PROBE_TEXTS.notLoggedIn : briefReason(error)
    entry.core.handle({ type: 'switchDied', ...(reason ? { reason } : {}) })
    // Not pending again: the core gave up carrying on by itself — the tab is the controller's.
    return entry.core.switchPending
  }

  // ------------------------------------------------------------ the window

  hold(tabId: TabId, cardId: string): void {
    this.entries.get(tabId)?.core.handle({ type: 'hold', cardId })
  }

  answerNow(tabId: TabId, cardId: string): void {
    this.entries.get(tabId)?.core.handle({ type: 'answerNow', cardId })
  }

  /** The person's own Remote Control switch. */
  remoteWanted(tabId: TabId, wanted: boolean): void {
    this.entries.get(tabId)?.core.handle({ type: 'remoteWanted', wanted })
  }

  viewOf(tabId: TabId): AutonomyView {
    return this.entries.get(tabId)?.core.view ?? NO_AUTONOMY
  }

  // --------------------------------------------------------------- the app

  systemResumed(): void {
    if (this.frozen) return
    for (const entry of this.entries.values()) entry.core.handle({ type: 'systemResumed' })
  }

  /**
   * Qclod is going down. A deliberate quit lets go of what was being carried on
   * (decision 8); a session end or an update restart keeps it for the next
   * start. Either way the cores stop here: the sessions about to be closed are
   * no crash and no idle to write down.
   */
  quitting(deliberate: boolean): void {
    if (this.frozen) return
    if (deliberate) for (const entry of this.entries.values()) entry.core.handle({ type: 'personQuit' })
    this.frozen = true
    for (const entry of this.entries.values()) entry.core.dispose()
  }

  // --------------------------------------------------------------- inside

  private detach(entry: Entry): void {
    for (const stop of entry.unsubscribe) stop()
    entry.unsubscribe = []
    entry.session = null
  }

  private refreshAwake(): void {
    const all = [...this.entries.values()]
    this.deps.onAwakeChange(awakeNeeded(all.map((e) => e.status), all.map((e) => e.view)))
  }

  private event(id: TabId, entry: Entry, event: AutonomyEvent): void {
    switch (event.type) {
      case 'view':
        entry.view = event.view
        this.deps.manager.get(id)?.setAutonomyView(event.view)
        this.refreshAwake()
        return
      case 'notice': {
        const text = noticeText(event.notice)
        this.deps.controller.notice(id, text, ERROR_NOTICES.has(event.notice.kind) ? 'error' : 'info')
        if (event.alert) this.deps.alert(id, text)
        return
      }
      case 'persist':
        this.deps.controller.setAutonomyRecord(id, event.record)
        return
    }
  }

  /** The core's command, carried out on the tab's current session. */
  private run(id: TabId, command: AutonomyCommand): void {
    const session = this.deps.manager.get(id)
    switch (command.type) {
      case 'restartProcess':
        this.deps.controller.revive(id).catch((err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err)
          this.deps.controller.notice(id, `Сессия не запустилась: ${reason}`, 'error')
        })
        return
      case 'answerQuestion':
        session?.autoAnswerQuestion(command.cardId, command.answers)
        return
      case 'approvePlan':
        void session?.autoApprovePlan(command.cardId)?.catch(() => undefined)
        return
      case 'sendContinue':
        session?.send({ text: CONTINUE_TEXT, attachments: [] }, { auto: true })
        return
      case 'switchAccount': {
        // Heard only while the core still expects the move: a second call is nothing.
        const failed = (): void => {
          const entry = this.entries.get(id)
          if (!this.frozen && entry) entry.core.handle({ type: 'switchFailed', resetsAt: command.resetsAt, weekly: command.weekly })
        }
        // The person wrote or pressed «Стоп» meanwhile: the chat is theirs, it moves nowhere.
        const wanted = (): boolean => !this.frozen && this.entries.get(id)?.core.switchPending === true
        const accounts = this.deps.accounts
        const probeFailed = command.failed
        // Not from inside the core's own handle(): the move closes this very session.
        setTimeout(() => {
          if (this.frozen || !this.entries.has(id)) return
          if (probeFailed) {
            // The account moved to did not take the work: the next one, or back to the first limit.
            const next = accounts?.switchFailed?.(id, probeFailed.reason, failed, wanted)
            if (next) next.catch(failed)
            else failed()
            return
          }
          const move = accounts?.switchAtLimit(id, wanted) ?? Promise.resolve(false)
          move.then((ok) => (ok ? undefined : failed()), failed)
        }, 0)
        return
      }
      case 'switchSettled':
        this.deps.accounts?.switchSettled?.(id)
        return
      case 'enableRemote': {
        // The CLI may take up to a minute to answer: nothing waits for it here,
        // and a slow answer is no error (ruling S3-R1).
        const title = this.deps.controller.list().find((tab) => tab.id === id)?.title
        void session?.setRemote(true, title)?.catch(() => undefined)
        return
      }
    }
  }
}
