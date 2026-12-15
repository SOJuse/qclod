import { repairRibbon } from '../../shared/ribbonRepair'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type {
  CommandInfo,
  LaunchOverrides,
  PanelData,
  PanelEvent,
  PanelSnapshot,
  RibbonChange,
  RibbonEvent,
  RibbonItem,
  RibbonSnapshot,
  SessionStatus,
  SessionSummary,
  StatusEvent,
  TabAutonomyRecord,
  TabId,
  TabServer,
  TabState,
  UserInput
} from '../../shared/types'
import { isDirectory, loadTabs, saveTabs, type LoadedTab } from '../store/tabsStore'
import type { LayoutStore } from '../store/layoutStore'
import { MAX_QUEUED, seedFromTranscript, type AgentSession, type SessionSeed } from '../agent/AgentSession'
import { EMPTY_PANEL } from '../agent/panelData'
import { classifyStartFailure, LOGIN_NEEDED_TEXT } from '../agent/startFailure'
import { attentionFrom } from '../notifications'
import type { AgentSessionManager } from '../agent/AgentSessionManager'
import { ACCOUNT_TEXTS, accountOf, MAIN_ACCOUNT_ID } from '../../shared/accounts'
import { cleanTitle, titleFromMessage } from '../../shared/chatTitle'
import { projectKey } from '../../shared/projects'

export interface TabHistory {
  list: (cwd: string) => Promise<SessionSummary[]>
  /**
   * A past conversation, read from its transcript in the folder it ran in;
   * `configDir` (учётки) — under that profile rather than the main one.
   */
  transcript: (sessionId: string, cwd: string, configDir?: string) => Promise<unknown[]>
}

/** Учётки, as the tabs need them (accounts/AccountService.ts). */
export interface TabAccounts {
  has(id: string): boolean
  /** The account a new local chat gets. */
  defaultId(): string
  /** The profile's CLAUDE_CONFIG_DIR; null for «Основная» (or one that is gone). */
  configDir(id: string | undefined): string | null
  /** The conversation's transcript copied from one account's profile to another's; false — it could not be. */
  copyConversation(sessionId: string, cwd: string, fromId: string, toId: string): boolean
  name(id: string | undefined): string
  /** What a chat of that account saw of its limits. */
  noteLimits?(id: string, limits: PanelData['limits']): void
}

/** What the autonomy host (autonomy/autonomyHost.ts) is told about the tabs and their sessions. */
export interface AutonomyHooks {
  /** `server`: a server chat, whose core lives in its relay (stage 6). */
  tabAdded(id: TabId, record: TabAutonomyRecord | undefined, server?: TabServer): void
  tabClosed(id: TabId): void
  sessionAdopted(id: TabId, session: AgentSession): void
  /**
   * Once per new session, after it started and was handed what it was owed.
   * clean — a fresh conversation in place of a resume that would not open.
   */
  sessionUp(id: TabId, session: AgentSession, carried: number, clean?: boolean): void
  /** The person wrote while the tab's session was being swapped: no session heard it. */
  personActed?(id: TabId): void
  /**
   * Учётки: the tab's process died before it introduced itself (`error` — its
   * raw last words). True — the chat had just been moved to another account at
   * a limit and the host takes it from here (the next account, or back): no
   * «Войти», no clean session.
   */
  switchDied?(id: TabId, error: string): boolean
}

export interface TabControllerDeps {
  manager: AgentSessionManager
  /** Учётки; without them every local chat is «Основная». */
  accounts?: TabAccounts
  autonomy?: AutonomyHooks
  storeDir: string
  /** userData/layout.json: the split, the active chat, the projects. */
  layout: LayoutStore
  /** Where a tab lands when nothing else is known. */
  defaultCwd: string
  /** Launch options a new tab starts with, from settings. */
  getDefaults: () => LaunchOverrides
  history: TabHistory
  /** Stage 6: a server project's past conversations, from its relay (сверка F21). */
  serverHistory?: (cwd: string, hostId: string) => Promise<SessionSummary[]>
  /**
   * «Переименовать»: the title written into a local conversation's own record,
   * so the history shows it once the chat is closed. `configDir` (учётки) — the
   * profile the conversation lives under. Rejects when it could not be written.
   */
  renameSession?: (sessionId: string, title: string, cwd: string, configDir?: string) => Promise<void>
  onChanged: (tabs: TabState[]) => void
  onRibbon: (event: RibbonEvent) => void
  onPanel: (event: PanelEvent) => void
  onStatus: (event: StatusEvent) => void
  onCommands: (event: { tabId: TabId; commands: CommandInfo[] }) => void
}

/** An autonomy record that says anything: a tab with one keeps its process (F13) and tabs.json its record. */
function isCarryingOn(record: TabAutonomyRecord | undefined): boolean {
  return record !== undefined && (record.working === true || record.remote === true || record.limitUntil !== undefined)
}

let lastRibbonRev = 0

/**
 * The next ribbon revision, shared by every tab and session in the process.
 * A tab's session is replaced on restart or recovery, and a restored tab's
 * preview is taken over by its session: a counter of their own would start
 * again from zero and make the new changes look older than the window's.
 */
function nextRibbonRev(): number {
  lastRibbonRev += 1
  return lastRibbonRev
}

/**
 * Owns the list of tabs and keeps each one's agent in step with it.
 *
 * Two decisions from the spec live here. Only the active tab and the chats in
 * the split start their agents (6.12, 2.1) — starting every restored tab's
 * would spawn a process per tab at launch, which is what made v1 feel heavy.
 * A chat that leaves the split keeps its agent: only «Закрыть чат», «Начать
 * заново» and quitting stop one. And a tab remembers which
 * conversation it was in, so reopening the app picks it back up instead of
 * losing it (6.9); what is remembered is the id, never the words.
 */
export class TabController {
  private tabs: TabState[] = []
  private activeId: TabId | null = null
  private readonly pending = new Set<Promise<unknown>>()
  private readonly lastStatus = new Map<TabId, SessionStatus>()
  /**
   * What a restored tab shows before its agent is started: its conversation
   * read from the record. Only for tabs with no session — the session that
   * starts takes the preview over.
   */
  private readonly previews = new Map<TabId, SessionSeed>()
  /** Previews still being read, so a second ask waits for the same read. */
  private readonly previewing = new Map<TabId, Promise<SessionSeed | null>>()
  /**
   * The revision of each tab's last ribbon change. Given when the change is
   * made, not when it is sent, so a snapshot and the events still waiting in
   * the batch can be told apart: whatever the snapshot already holds carries a
   * revision no newer than its own.
   */
  private readonly ribbonRevs = new Map<TabId, number>()
  /** The plan's windows as last reported, by account (учётки): they are the account's, not a tab's. */
  private readonly planLimits = new Map<string, PanelData['limits']>()
  /**
   * Tabs whose session is being swapped — restart, retry, recovery — from
   * before the old one closes until the new one is up. While a tab is here
   * the swapper gives it its session: anyone else starting one (a click on
   * the tab) would open the conversation being left, a second time.
   */
  private readonly replacing = new Set<TabId>()
  /** Dead sessions left to the autonomy host (`switchDied`): never announced as up. */
  private readonly leftToHost = new WeakSet<AgentSession>()
  /**
   * What the user sent while the tab's session was being swapped. The swapper
   * hands it to the new session after the old one's queue (`handOver`).
   */
  private readonly held = new Map<TabId, UserInput[]>()
  /** The automatic title each renamed chat had: an emptied name goes back to it. */
  private readonly autoTitles = new Map<TabId, string>()
  /**
   * Chats whose title is not in their conversation's record yet: no session id
   * so far, or the record was not there to write to. Tried again when the
   * session introduces itself and when a turn ends.
   */
  private readonly titleOwed = new Set<TabId>()

  constructor(private readonly deps: TabControllerDeps) {}

  list(): TabState[] {
    return this.tabs.map((tab) => ({ ...tab }))
  }

  get activeTabId(): TabId | null {
    return this.activeId
  }

  itemsOf(id: TabId): RibbonItem[] {
    return this.deps.manager.get(id)?.items ?? this.previews.get(id)?.builder.items ?? []
  }

  /**
   * The tab's whole ribbon and the revision it is at, for a window that
   * missed the events — reloaded, or seeing the tab for the first time.
   */
  ribbonOf(id: TabId): RibbonSnapshot {
    const session = this.deps.manager.get(id)
    const todo = session ? session.todo : (this.previews.get(id)?.builder.todo ?? null)
    // Hotfix 1.0.5: a broken item is made whole or left out here too, so a chat opens.
    return { rev: this.ribbonRevs.get(id) ?? 0, items: repairRibbon(this.itemsOf(id)), todo }
  }

  /**
   * The tab's whole panel, for a window that missed the events — reloaded,
   * or just opened. A tab not started yet reports what its record says.
   */
  panelOf(id: TabId): PanelSnapshot {
    return (
      this.deps.manager.get(id)?.panelSnapshot() ??
      this.previews.get(id)?.collector.snapshot ?? { rev: 0, data: EMPTY_PANEL }
    )
  }

  sessionIdOf(id: TabId): string | null {
    return this.deps.manager.get(id)?.sessionId ?? null
  }

  /** Lets a caller — a test, or shutdown — wait for in-flight starts. */
  async whenSettled(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]).catch(() => undefined)
    }
    for (const tab of this.tabs) {
      await this.deps.manager.get(tab.id)?.whenIdle()
    }
  }

  async restore(): Promise<TabState[]> {
    const { layout } = this.deps
    const stored: LoadedTab[] = loadTabs(this.deps.storeDir)
    if (stored.length === 0) {
      const tab = this.create(this.deps.defaultCwd)
      layout.prune([tab.id])
      return this.list()
    }

    for (const tab of stored) {
      this.tabs.push({
        id: tab.id,
        cwd: tab.cwd,
        title: tab.title,
        ...(tab.titleCustom ? { titleCustom: true as const } : {}),
        overrides: tab.overrides,
        ...(tab.lastSessionId ? { lastSessionId: tab.lastSessionId } : {}),
        ...(tab.autonomy ? { autonomy: tab.autonomy } : {}),
        ...(tab.server ? { server: { ...tab.server } } : {}),
        // An account deleted meanwhile: the chat is «Основная» again.
        ...(tab.accountId && this.deps.accounts?.has(tab.accountId) ? { accountId: tab.accountId } : {}),
        status: 'stopped',
        badge: false,
        // A server's folder is not looked for here (stage 6).
        missingCwd: tab.server ? false : tab.missingCwd
      })
      this.deps.autonomy?.tabAdded(tab.id, tab.autonomy, tab.server)
    }

    // A tabs.json from before projects existed: its folders become projects,
    // so closing their last chat does not take them off the list.
    for (const tab of this.tabs) layout.addProject(tab.cwd, tab.server?.hostId)

    // The layout may name chats that are gone. The active one is the saved
    // one if it is still here, else the first pane still alive, else the
    // first tab (П12).
    const ids = this.tabs.map((tab) => tab.id)
    const saved = layout.get().active
    layout.prune(ids)
    const panes = layout.get().panes
    this.setActiveId(saved !== null && ids.includes(saved) ? saved : (panes[0] ?? ids[0] ?? null))
    this.emit()
    // Every tab shows its conversation straight away, read from the record;
    // only the active one and those in the split get a process (spec 2.1: an
    // agent starts when its chat is first seen).
    for (const tab of this.tabs) this.track(this.preview(tab.id))
    // A tab that was working, wants Remote Control or waits out a limit has a
    // process too, seen or not (spec 3.5): its autonomy carries on there.
    const carrying = this.tabs.filter((tab) => isCarryingOn(tab.autonomy)).map((tab) => tab.id)
    const visible = new Set([...(this.activeId ? [this.activeId] : []), ...panes, ...carrying])
    for (const id of visible) this.track(this.ensureSession(id))
    return this.list()
  }

  create(
    cwd: string,
    overrides: LaunchOverrides = this.deps.getDefaults(),
    title?: string,
    /** A conversation to continue, set before the session is ever started. */
    lastSessionId?: string,
    /** Stage 6: the chat runs on this server, through its relay. */
    server?: TabServer,
    /** Учётки: the chat's account; absent — the default one from the settings. */
    accountId?: string
  ): TabState {
    const account = server ? undefined : this.accountFor(accountId)
    const tab: TabState = {
      id: randomUUID(),
      cwd,
      title: title ?? this.folderTitle(cwd),
      overrides,
      ...(lastSessionId ? { lastSessionId } : {}),
      ...(server ? { server: { hostId: server.hostId } } : {}),
      ...(account ? { accountId: account } : {}),
      status: 'stopped',
      badge: false,
      missingCwd: server ? false : !isDirectory(cwd)
    }
    this.tabs.push(tab)
    this.deps.autonomy?.tabAdded(tab.id, undefined, tab.server)
    // A chat's folder is a project from then on, and stays one after it closes.
    this.deps.layout.addProject(cwd, server?.hostId)
    this.setActiveId(tab.id)
    this.persist()
    this.emit()
    this.track(this.ensureSession(tab.id))
    return { ...tab }
  }

  /**
   * Opens a past conversation in its own tab — or, if a chat is in it
   * already, makes that chat active: two agents on one conversation would
   * write over each other's transcript.
   *
   * The tab is created already pointing at that session, so the usual resume
   * path brings the ribbon back — there is no second way to load a
   * conversation that could drift from the first.
   */
  openSession(cwd: string, sessionId: string, title?: string, hostId?: string): TabState {
    const open = this.tabs.find((tab) => tab.lastSessionId === sessionId && tab.server?.hostId === hostId)
    if (open) {
      this.track(this.activate(open.id))
      return { ...open }
    }
    // The pointer is set as the tab is made, so the one session it starts is
    // already the right one. Creating a tab and then swapping its session
    // leaves the first one running: an orphan agent whose own init overwrites
    // the stored id with a throwaway. On a server it goes as session.open's
    // resume (сверка F21).
    // The past conversations listed are the main profile's (учётки): it opens there.
    return this.create(cwd, {}, title, sessionId, hostId ? { hostId } : undefined, MAIN_ACCOUNT_ID)
  }

  /** Учётки: the account a new chat gets — the one asked for if it exists, else the default; none for «Основная». */
  private accountFor(asked: string | undefined): string | undefined {
    const accounts = this.deps.accounts
    if (!accounts) return undefined
    const id = asked !== undefined && accounts.has(asked) ? asked : accounts.defaultId()
    return id === MAIN_ACCOUNT_ID || !accounts.has(id) ? undefined : id
  }

  /** The profile folder of the tab's Claude Code; undefined — the main one. */
  private configDirOf(tab: TabState): string | undefined {
    if (tab.server || !tab.accountId) return undefined
    return this.deps.accounts?.configDir(tab.accountId) ?? undefined
  }

  /** The empty chat's list of past conversations opens them here. */
  openHistory(cwd: string, sessionId: string, title?: string): TabState {
    return this.openSession(cwd, sessionId, title)
  }

  /**
   * The chats now side by side in the split. Ids that are no live chat are
   * dropped; each of the rest gets its agent. One that leaves the split keeps
   * its agent (F13).
   */
  async setPanes(ids: TabId[]): Promise<void> {
    const alive = ids.filter((id) => this.tabs.some((tab) => tab.id === id))
    this.deps.layout.patch({ panes: alive })
    const starting = alive.map((id) => this.ensureSession(id))
    for (const work of starting) this.track(work)
    await Promise.all(starting)
  }

  async activate(id: TabId): Promise<void> {
    if (!this.tabs.some((tab) => tab.id === id)) return
    this.setActiveId(id)
    this.patch(id, { badge: false })
    // A background tab's agent comes up the moment the user looks at it.
    await this.ensureSession(id)
  }

  async close(id: TabId): Promise<void> {
    const index = this.tabs.findIndex((tab) => tab.id === id)
    if (index === -1) return
    const [closed] = this.tabs.splice(index, 1)
    this.previews.delete(id)
    this.ribbonRevs.delete(id)
    this.autoTitles.delete(id)
    this.titleOwed.delete(id)
    this.deps.autonomy?.tabClosed(id)
    await this.deps.manager.close(id)

    if (this.activeId === id) {
      this.setActiveId(this.tabs[Math.min(index, this.tabs.length - 1)]?.id ?? null)
    }
    // Never leave the window with nothing in it: the last chat closed, a new
    // one opens in the same folder (its project stays). A folder that is gone
    // could host no agent, so then the default one.
    if (this.tabs.length === 0) {
      // A server chat's successor is a chat in the same folder on the same server (сверка F6).
      if (closed?.server) {
        this.create(closed.cwd, this.deps.getDefaults(), undefined, undefined, { hostId: closed.server.hostId })
      } else this.create(closed && !closed.missingCwd ? closed.cwd : this.deps.defaultCwd)
    } else {
      this.persist()
      this.emit()
    }
    this.deps.layout.prune(this.tabs.map((tab) => tab.id))
  }

  /** «Начать заново»: a new session, and the old conversation is let go. */
  async restart(id: TabId): Promise<void> {
    await this.replaceSession(id, (tab) => {
      // Forgotten on disk now, not when the new session first answers: a
      // launch in between would pick the old conversation back up.
      delete tab.lastSessionId
      // A new conversation names itself again, unless the person named the chat.
      if (!tab.titleCustom) tab.title = this.folderTitle(tab.cwd)
      this.autoTitles.delete(id)
      // A server chat's old session was closed there; the next one is new.
      if (tab.server) delete tab.server.relaySessionId
      this.persist()
      this.emit()
    })
  }

  /**
   * «Повторить»: the session never got to the conversation — no agent, not
   * logged in — so the same conversation is opened again once the cause is
   * fixed. Unlike `restart`, the stored id is kept and resumed — and what
   * the user said to the session that died never reached an agent, so it
   * goes to the new one as it was sent, once (it is on screen already).
   */
  async retry(id: TabId): Promise<void> {
    // Already being swapped — a second click, or a retry after login racing
    // the user's own: that swap resends what was unsent, and a second one
    // would close its new session mid-turn and send it all again.
    if (this.replacing.has(id)) return
    const unsent = this.deps.manager.get(id)?.sentBeforeInit ?? []
    // Resent only into the session this retry starts (`replaceSession`).
    // A server chat's agent is let go of and attached again, not stopped.
    await this.replaceSession(id, () => undefined, unsent, this.isServer(id))
  }

  /**
   * «Перезапустить сессию»: the tab's Claude Code process is closed and a new
   * one resumes the same conversation, so MCP servers, plugins and settings
   * changed meanwhile are read again; the ribbon stays, and what was on the
   * strip goes to the new process. The person's own act: a turn it cut short
   * is not carried on with «продолжай» (stage 3), and a limit being waited out
   * is theirs again. Not for a server chat: its process lives in the relay,
   * and there is no restart of it from here yet.
   */
  async reload(id: TabId): Promise<boolean> {
    if (!this.canReload(id)) return false
    this.deps.autonomy?.personActed?.(id)
    const unsent = this.deps.manager.get(id)?.sentBeforeInit ?? []
    return this.replaceSession(id, () => undefined, unsent)
  }

  /** A local chat that is not being swapped already. */
  canReload(id: TabId): boolean {
    return this.tabs.some((t) => t.id === id) && !this.isServer(id) && !this.replacing.has(id)
  }

  /** Учётки: the tab's account; «Основная» when it has none (a server chat included). */
  accountOf(id: TabId): string {
    const tab = this.tabs.find((t) => t.id === id)
    return tab ? accountOf(tab) : MAIN_ACCOUNT_ID
  }

  /**
   * Учётки: the chat goes on under another account. Its process is closed
   * («Перезапустить сессию»'s way), the conversation's transcript is copied
   * into the other profile and resumed there under the same id; what was on
   * the strip goes along. When the transcript cannot be copied the chat starts
   * a new conversation under the new account, and says so. `auto` — Qclod's
   * own move at a limit: no person acted, and the caller says what happened.
   * 'resumed' / 'fresh' — it moved; false — it did not (a server chat, the
   * same account, one being swapped already, an account that is gone).
   */
  async switchAccount(id: TabId, accountId: string, opts: { auto?: boolean } = {}): Promise<'resumed' | 'fresh' | false> {
    const tab = this.tabs.find((t) => t.id === id)
    const accounts = this.deps.accounts
    if (!tab || tab.server || !accounts || this.replacing.has(id)) return false
    const from = accountOf(tab)
    if (from === accountId || !accounts.has(accountId)) return false
    if (!opts.auto) this.deps.autonomy?.personActed?.(id)
    const unsent = this.deps.manager.get(id)?.sentBeforeInit ?? []
    let outcome: 'resumed' | 'fresh' = 'resumed'
    const started = await this.replaceSession(
      id,
      (t) => {
        // Copied once the old process is gone: its transcript is whole by then.
        const sessionId = t.lastSessionId
        if (sessionId && !accounts.copyConversation(sessionId, t.cwd, from, accountId)) {
          delete t.lastSessionId
          outcome = 'fresh'
        }
        if (accountId === MAIN_ACCOUNT_ID) delete t.accountId
        else t.accountId = accountId
        this.persist()
        this.emit()
        const name = accounts.name(accountId)
        if (outcome === 'fresh') this.notice(id, ACCOUNT_TEXTS.fresh(name), 'info')
        else if (!opts.auto) this.notice(id, ACCOUNT_TEXTS.switched(name), 'info')
      },
      unsent,
      false,
      () => outcome === 'fresh'
    )
    // The tab was closed or given a session meanwhile: its account is changed only if prepare ran.
    return started ? outcome : false
  }

  /**
   * Stage 6: a server chat's session again from its relay — after a new relay,
   * or anything that left the window's ribbon behind the journal. The agent
   * there is let go of and attached again, never stopped.
   */
  async reattach(id: TabId): Promise<boolean> {
    if (!this.isServer(id) || this.replacing.has(id)) return false
    return this.replaceSession(id, () => undefined, [], true)
  }

  private isServer(id: TabId): boolean {
    return this.tabs.some((t) => t.id === id && t.server !== undefined)
  }

  /**
   * The autonomy core restarts a tab whose process died: the same
   * conversation, the stored id kept and resumed, as `retry` does. What the
   * dead session never got to an agent, and its strip, go to the new one.
   * False when no new session was started here (a swap is already running, the
   * tab is gone, someone else started it).
   */
  async revive(id: TabId): Promise<boolean> {
    if (this.replacing.has(id)) return false
    const unsent = this.deps.manager.get(id)?.sentBeforeInit ?? []
    return this.replaceSession(id, () => undefined, unsent, this.isServer(id))
  }

  /** A line in the tab's ribbon from outside its session (the autonomy host). */
  notice(id: TabId, text: string, tone: 'info' | 'error'): void {
    // The tab's ribbon is its session's, or — between sessions — its preview's.
    const builder = this.deps.manager.get(id) ?? this.previews.get(id)?.builder
    if (builder) this.emitRibbon(id, builder.notice(text, tone))
  }

  /** The tab's autonomy record, as tabs.json keeps it; written only when it changed. */
  setAutonomyRecord(id: TabId, record: TabAutonomyRecord): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    const empty = !isCarryingOn(record)
    const same = empty
      ? tab.autonomy === undefined
      : JSON.stringify(tab.autonomy, Object.keys(tab.autonomy ?? {}).sort()) ===
        JSON.stringify(record, Object.keys(record).sort())
    if (same) return
    if (empty) delete tab.autonomy
    else tab.autonomy = { ...record }
    this.persist()
  }

  /**
   * The user has just logged in: every tab that stopped for want of it
   * carries on by itself, as «Повторить» would — what was written there goes
   * to the new session once. One at a time, so the agents do not all start
   * at once; one that cannot carry on says so in its own ribbon and does not
   * hold the others back.
   */
  async afterLogin(): Promise<void> {
    const waiting = this.tabs.flatMap((tab) => {
      const session = this.deps.manager.get(tab.id)
      return session && this.waitsForLogin(tab.id, session) ? [{ id: tab.id, session }] : []
    })
    for (const { id, session } of waiting) {
      // Asked again just before: while an earlier tab was retried this one
      // may have been retried by hand, closed, or retried by another login.
      if (!this.waitsForLogin(id, session)) continue
      try {
        await this.retry(id)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        // The tab's ribbon is its session's, or — between sessions — its preview's.
        const builder = this.deps.manager.get(id) ?? this.previews.get(id)?.builder
        if (builder) this.emitRibbon(id, builder.notice(`Сессия не запустилась: ${reason}`, 'error'))
        else console.warn(`Вкладка ${id} не продолжила после входа: ${reason}`)
      }
    }
  }

  /** The tab's session is still this one, died for want of a login, and nobody is swapping it. */
  private waitsForLogin(id: TabId, session: AgentSession): boolean {
    return (
      this.deps.manager.get(id) === session &&
      !this.replacing.has(id) &&
      session.status === 'error' &&
      session.error !== undefined &&
      classifyStartFailure(session.error) === 'not-logged-in'
    )
  }

  /**
   * Closes the tab's session and starts the next one in its place. The
   * conversation the window shows stays, and the new session's items number
   * on after it — as on recovery from a dead session. A fresh ribbon here
   * would leave the window holding items main no longer has, and new ones
   * under the same ids. `prepare` runs once the old session is gone and
   * before the new one starts. `unsent` and the old session's queue go to
   * the new one (`handOver`). True when it started the tab's new session.
   */
  private async replaceSession(
    id: TabId,
    prepare: (tab: TabState) => void,
    unsent: UserInput[] = [],
    /** Stage 6: a server chat's agent is let go of, and the new session attaches to it. */
    detach = false,
    /** Учётки: asked once the new session is up — a fresh conversation in place of the old one. */
    clean?: () => boolean
  ): Promise<boolean> {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return false
    const old = this.deps.manager.get(id)
    const seed = old?.successorSeed()
    // Taken before the old session goes: closing it would drop the queue.
    // Taken, not cancelled in the old CLI: while it is disposed (up to 5 s)
    // it may still fold them into its own conversation. Acceptable — that
    // conversation is being let go, and the new session sends them again.
    const queued = old?.takeQueue() ?? []
    // In place before the old session goes: while it closes the tab has no
    // session, and a snapshot taken then must not come back empty.
    if (seed) this.previews.set(id, seed)
    else this.previews.delete(id)
    this.replacing.add(id)
    try {
      await (detach ? this.deps.manager.close(id, { detachOnly: true }) : this.deps.manager.close(id))
      // Closed while the old session was closing: nothing to start.
      if (!this.tabs.includes(tab)) {
        this.previews.delete(id)
        return false
      }
      // Someone else has given the tab a session meanwhile: it stays, and
      // takes over the queue. What never reached an agent is resent only
      // into a session started here: one someone else gave the tab was sent
      // its own messages.
      const started = !this.deps.manager.get(id)
      let created: AgentSession | undefined
      if (started) {
        prepare(tab)
        // The new session is announced below, once it has what it was owed.
        created = await this.startSession(id, false)
      }
      const carried = (started ? unsent.length : 0) + queued.length + (this.held.get(id)?.length ?? 0)
      const fresh = this.deps.manager.get(id)
      this.handOver(id, fresh, started ? unsent : [], queued)
      // A resume that died while starting was replaced by a clean session in
      // there (recoverFromDeadSession), which announced that one itself.
      if (started && fresh && fresh === created && !this.leftToHost.has(fresh)) {
        if (clean?.() === true) this.deps.autonomy?.sessionUp(id, fresh, carried, true)
        else this.deps.autonomy?.sessionUp(id, fresh, carried)
      }
      return started
    } finally {
      this.replacing.delete(id)
      this.held.delete(id)
    }
  }

  /**
   * What a replaced session still owed the user goes to the one taking its
   * place: first what it was given and never got to the agent — on screen
   * already, so sent again without a second bubble — then its strip: what the
   * old agent never read, sent again as if just typed. A message must not
   * vanish because the session under it was swapped (ruling C8).
   */
  private handOver(
    id: TabId,
    fresh: AgentSession | undefined,
    unsent: UserInput[],
    queued: UserInput[]
  ): void {
    const held = this.held.get(id) ?? []
    this.held.delete(id)
    if (!fresh) return
    for (const sent of unsent) fresh.resend(sent)
    fresh.requeue([...queued, ...held])
  }

  /**
   * A message from the user for this tab. While the session is being swapped
   * it is held and goes to the one taking its place; otherwise the session
   * takes it or refuses it. False means it went nowhere, and the window gives
   * it back to the input line.
   */
  send(id: TabId, input: UserInput): boolean {
    if (this.replacing.has(id)) {
      const held = this.held.get(id) ?? []
      if (held.length >= MAX_QUEUED) return false
      held.push(input)
      this.held.set(id, held)
      this.deps.autonomy?.personActed?.(id)
      this.titleFromFirstMessage(id, input.text)
      return true
    }
    const taken = this.deps.manager.get(id)?.send(input) ?? false
    if (taken) this.titleFromFirstMessage(id, input.text)
    return taken
  }

  /** What a chat is called until it is named or spoken to: its folder. */
  private folderTitle(cwd: string): string {
    return basename(cwd) || cwd
  }

  /**
   * A chat still called by its folder takes its title from what the person
   * wrote. Only their own messages come through `send`: a slash command names
   * nothing, and neither does Qclod's «продолжай». The person's own title stays.
   */
  private titleFromFirstMessage(id: TabId, text: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || tab.titleCustom || tab.title !== this.folderTitle(tab.cwd)) return
    const title = titleFromMessage(text)
    if (!title || title === tab.title) return
    tab.title = title
    this.persist()
    this.emit()
  }

  /**
   * «Переименовать»: the person's own title, kept in tabs.json and written into
   * a local conversation's record. An empty one gives the automatic title back.
   * A server chat keeps its title here only: its relay has no way to rename.
   */
  rename(id: TabId, title: string): TabState | undefined {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return undefined
    const clean = cleanTitle(title)
    if (clean === '' && !tab.titleCustom) return { ...tab }
    if (clean === tab.title && tab.titleCustom) return { ...tab }
    if (clean !== '') {
      if (!tab.titleCustom) this.autoTitles.set(id, tab.title)
      tab.title = clean
      tab.titleCustom = true
    } else {
      delete tab.titleCustom
      tab.title = this.autoTitles.get(id) ?? this.folderTitle(tab.cwd)
      this.autoTitles.delete(id)
    }
    this.persist()
    this.emit()
    // The record cannot lose a title, so an emptied one is replaced by the automatic one there.
    this.writeTitle(tab)
    return { ...tab }
  }

  /** The chat's title into its conversation's record; owed until there is one to write to. */
  private writeTitle(tab: TabState): void {
    const rename = this.deps.renameSession
    if (tab.server || !rename) return
    const sessionId = tab.lastSessionId
    this.titleOwed.add(tab.id)
    if (!sessionId) return
    const title = tab.title
    this.track(
      rename(sessionId, title, tab.cwd, this.configDirOf(tab)).then(
        () => {
          // Renamed again or moved to another conversation meanwhile: that write settles it.
          if (tab.title === title && tab.lastSessionId === sessionId) this.titleOwed.delete(tab.id)
        },
        // No record yet (a session that has not written a line): tried again when a turn ends.
        () => undefined
      )
    )
  }

  /**
   * The chat takes the place before `beforeId` among the chats of its project,
   * or the last place there (null). The order of `tabs` is the sidebar's and
   * Ctrl+Tab's. False — nothing moved: a chat of another project, or its own place.
   */
  move(id: TabId, beforeId: TabId | null): boolean {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || id === beforeId) return false
    const keyOf = (t: TabState): string => projectKey(t.cwd, t.server?.hostId)
    const rest = this.tabs.filter((t) => t !== tab)
    let at: number
    if (beforeId === null) {
      at = rest.reduce((last, t, i) => (keyOf(t) === keyOf(tab) ? i + 1 : last), -1)
      // Alone in its project: there is no other place.
      if (at === -1) return false
    } else {
      at = rest.findIndex((t) => t.id === beforeId)
      if (at === -1 || keyOf(rest[at]!) !== keyOf(tab)) return false
    }
    const next = [...rest.slice(0, at), tab, ...rest.slice(at)]
    if (next.every((t, i) => t === this.tabs[i])) return false
    this.tabs = next
    this.persist()
    this.emit()
    return true
  }

  /** Records a launch option the user changed while the tab was running. */
  rememberOverride(id: TabId, patch: LaunchOverrides): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    tab.overrides = { ...tab.overrides, ...patch }
    this.persist()
    this.emit()
  }

  update(id: TabId, patch: Partial<TabState>): TabState | undefined {
    // A title from the window is the person's own: it goes the way «Переименовать» does.
    const { title, ...rest } = patch
    if (title !== undefined && !this.rename(id, title)) return undefined
    if (title !== undefined && Object.keys(rest).length === 0) return this.list().find((t) => t.id === id)
    const tab = this.patch(id, rest)
    if (tab) this.persist()
    return tab
  }

  /** Past conversations of this tab's folder, for the history screen (Task 14). */
  async history(id: TabId): Promise<SessionSummary[]> {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return []
    if (tab.server) return this.deps.serverHistory ? this.deps.serverHistory(tab.cwd, tab.server.hostId) : []
    return this.deps.history.list(tab.cwd)
  }

  /** Quitting: local agents stop; a server chat's agent goes on there (Review Focus 3). */
  async disposeAll(): Promise<void> {
    await this.deps.manager.disposeAll({ detachOnly: true })
  }

  // ------------------------------------------------------------- sessions

  private async ensureSession(id: TabId): Promise<void> {
    // Being swapped: the swapper starts the session.
    if (this.replacing.has(id)) return
    await this.startSession(id)
  }

  /**
   * `announce` false: the caller tells the autonomy host about the session
   * itself (`replaceSession`). The session made here, if one was.
   */
  private async startSession(id: TabId, announce = true): Promise<AgentSession | undefined> {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return undefined
    // A folder that is gone cannot host an agent; the tab stays, flagged, so
    // the user can see what happened and pick a new folder.
    if (tab.missingCwd) return undefined
    if (this.deps.manager.get(id)) return undefined

    // The conversation is already on screen from the record; the session
    // carries on from that same ribbon, so nothing is drawn twice and new
    // items number on after the old ones. A record that cannot be read costs
    // the preview, not the agent.
    const seed = await this.preview(id).catch(() => null)
    // Closed, or started by another call, while the record was read.
    if (!this.tabs.includes(tab) || this.deps.manager.get(id)) return undefined

    const session = this.deps.manager.create(
      id,
      tab.cwd,
      this.launchOptions(tab),
      seed ?? undefined,
      tab.server,
      this.configDirOf(tab)
    )
    this.previews.delete(id)
    this.adopt(id, session)

    // A server chat with a session in its relay attaches to it; otherwise the
    // stored conversation is resumed — there by session.open (сверка F21).
    const resumeId = tab.server?.relaySessionId ? undefined : tab.lastSessionId
    if (resumeId) await this.resume(id, session, resumeId)
    else await session.start()
    if (tab.server?.relaySessionId && session.status === 'error' && /not_found|нет сессии/i.test(session.error ?? '')) {
      // The relay no longer has it (closed there, or a new relay): the next
      // try opens the conversation again by its id.
      delete tab.server.relaySessionId
      this.persist()
      this.patch(id, { canRetry: true })
    }

    this.rememberSession(id, session)
    // Not a session that recovery has already replaced: that one is dead.
    if (announce && this.deps.manager.get(id) === session && !this.leftToHost.has(session)) {
      this.deps.autonomy?.sessionUp(id, session, 0)
    }
    return session
  }

  /**
   * Reads a tab's past conversation and shows it — ribbon and panel —
   * without starting anything. A resumed CLI sends nothing at all, not even
   * `system/init`, until it is given something to answer, so the record is
   * the only way a restored tab can show anything before it is used. Asked
   * twice, it answers with what it already built.
   */
  private preview(id: TabId): Promise<SessionSeed | null> {
    const built = this.previews.get(id)
    if (built) return Promise.resolve(built)
    const reading = this.previewing.get(id)
    if (reading) return reading
    const work = this.buildPreview(id).finally(() => this.previewing.delete(id))
    this.previewing.set(id, work)
    return work
  }

  private async buildPreview(id: TabId): Promise<SessionSeed | null> {
    const tab = this.tabs.find((t) => t.id === id)
    const sessionId = tab?.lastSessionId
    // A server chat's record is its relay's journal: the session seeds from it.
    if (!tab || tab.missingCwd || tab.server || !sessionId || this.deps.manager.get(id)) return null

    // The file is read whole (before the last compaction too, subagent steps
    // included) and found by the tab's folder.
    const configDir = this.configDirOf(tab)
    const messages = configDir
      ? await this.deps.history.transcript(sessionId, tab.cwd, configDir)
      : await this.deps.history.transcript(sessionId, tab.cwd)
    // The tab may have moved on while the file was read.
    if (!this.tabs.includes(tab) || tab.lastSessionId !== sessionId || this.deps.manager.get(id)) {
      return null
    }

    const seed = seedFromTranscript(messages)
    const known = this.planLimits.get(accountOf(tab))
    if (known) seed.collector.setLimits(known)
    this.previews.set(id, seed)

    const changes: RibbonChange[] = seed.builder.items.map((item) => ({ kind: 'append', item }))
    const todo = seed.builder.todo
    if (todo) changes.push({ kind: 'todo', items: todo })
    this.emitRibbon(id, changes)
    this.emitWholePanel(id, seed.collector.snapshot)
    return seed
  }

  /**
   * Picks a conversation back up. A session that will not open — deleted,
   * moved, written by a newer CLI — must not cost the user their tab: they get
   * a clean one and a line in the ribbon saying what happened.
   */
  private async resume(id: TabId, session: AgentSession, resumeId: string): Promise<void> {
    await session.start(resumeId)
    if (session.status === 'error') {
      // A start that never made a driver — no executable, an SDK that would
      // not load — never reached the conversation: the error stays on screen
      // and the conversation stays remembered.
      if (session.launched) await this.recoverFromDeadSession(id, session)
      return
    }

    // Otherwise the failure comes out of the stream, whenever the CLI gets to
    // it: soon after start, or — since a resumed CLI says nothing until it is
    // spoken to — only once the first message is sent. Waiting for «idle»
    // does not see it: start() is idle before the CLI has tried anything.
    // Until the session introduces itself with init, an error means the
    // conversation did not open; after that it is the session's own.
    const stop = session.onStatus((status) => {
      if (session.sessionId !== null || status === 'stopped') return stop()
      if (status !== 'error') return
      stop()
      this.track(this.recoverFromDeadSession(id, session))
    })
    session.onSession(() => stop())
  }

  /**
   * The stored conversation would not open: give the tab a clean session.
   * The history stays on screen — the new session continues the dead one's
   * ribbon — but the panel starts over: it describes the new session.
   *
   * Except when the agent is not logged in: a clean session would die the
   * same way, so the tab stays as it is, in error, with «Войти» and
   * «Повторить».
   *
   * The stored id is not erased here. It is replaced once the new session
   * introduces itself (`rememberSession`), and not before: an agent that
   * dies before init for reasons of its own — a crash at
   * start — kills the clean session the same way, and then nothing shows
   * the conversation was at fault. Retrying a truly dead id on the next
   * launch costs one more notice; erasing a live one costs the conversation.
   */
  private async recoverFromDeadSession(id: TabId, dead: AgentSession): Promise<void> {
    if (this.deps.manager.get(id) !== dead) return
    // Учётки: the chat was just moved here at a limit — the account's failure,
    // not the conversation's. The host moves the chat on (or back), and the
    // swap closes this session; «продолжай» goes out again from the next one.
    if (this.deps.autonomy?.switchDied?.(id, dead.error ?? '') === true) {
      this.leftToHost.add(dead)
      return
    }
    const reason = dead.error ?? 'неизвестная причина'
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return

    // The raw error, before `explain` rewords it for the ribbon.
    const cause = classifyStartFailure(reason)
    if (cause === 'not-logged-in') {
      // A clean session would die the same way. The tab keeps its session,
      // its error and its conversation, and offers the way out.
      this.patch(id, { canRetry: true })
      // Said once: the dead session's own `fail` has usually said it already,
      // and a «Повторить» that fails the same way, with nothing sent since,
      // does not stack a second copy under the first.
      if (!dead.toldToLogIn()) this.emitRibbon(id, dead.notice(LOGIN_NEEDED_TEXT, 'error', 'login'))
      return
    }

    // Launched as the tab would be, minus «без проверок»: the clean session
    // is a new one, and that mode is never inherited (spec 5.4).
    const launch = this.launchOptions(tab)
    if (launch.permissionMode === 'bypassPermissions') delete launch.permissionMode
    // What the user said to the dead session never reached an agent; it is
    // on screen already and goes to the new one as it was sent.
    const unsent = dead.sentBeforeInit
    const queued = dead.takeQueue()
    const seed = dead.successorSeed()
    // Shown while the dead session closes, so a snapshot then is not empty.
    this.previews.set(id, seed)
    this.replacing.add(id)
    try {
      await this.deps.manager.close(id)
      // Closed while the dead session was closing: no agent for a tab that
      // is gone, and nothing resent to it.
      if (!this.tabs.includes(tab)) {
        this.previews.delete(id)
        return
      }
      // Someone else has given the tab a session meanwhile: it stays, and
      // takes over what was owed.
      const other = this.deps.manager.get(id)
      if (other) {
        this.handOver(id, other, unsent, queued)
        return
      }
      const fresh = this.deps.manager.create(id, tab.cwd, launch, seed, undefined, this.configDirOf(tab))
      this.previews.delete(id)
      this.adopt(id, fresh)
      const said =
        cause === 'missing-conversation'
          ? `Прошлую переписку открыть не удалось: ${reason}`
          : `Сессия не запустилась: ${reason}`
      this.emitRibbon(id, fresh.notice(said))
      await fresh.start()
      const carried = unsent.length + queued.length + (this.held.get(id)?.length ?? 0)
      this.handOver(id, fresh, unsent, queued)
      this.rememberSession(id, fresh)
      this.deps.autonomy?.sessionUp(id, fresh, carried, true)
    } finally {
      this.replacing.delete(id)
      this.held.delete(id)
    }
  }

  /**
   * Defaults first, the tab's own choices on top: a tab stored before a
   * setting existed still follows it, and a tab that picked its own mode
   * keeps it.
   */
  private launchOptions(tab: TabState): LaunchOverrides {
    return { ...this.deps.getDefaults(), ...tab.overrides }
  }

  /**
   * Connects a session that has just become the tab's, and sends its whole
   * panel. A patch only names what changed; a session that took another's
   * place — after a restart or a failed resume — would otherwise leave the
   * old one's cost and limits on screen. Its revision outranks them.
   */
  private adopt(id: TabId, session: AgentSession): void {
    this.wire(id, session)
    this.emitWholePanel(id, session.panelSnapshot())
    this.patch(id, { remote: session.remote })
    // A new process starts with Remote Control off. Whether it is turned on
    // again, and what the ribbon says about it, is the autonomy core's.
    this.deps.autonomy?.sessionAdopted(id, session)
  }

  private wire(id: TabId, session: AgentSession): void {
    // A session that has been replaced — restart, recovery — may still have
    // callbacks on their way; the tab's status, panel and stored id are its
    // successor's now. Ribbon changes still go out: the ribbon is shared.
    const current = (): boolean => this.deps.manager.get(id) === session
    session.onChange((changes) => this.emitRibbon(id, changes))
    session.onPanel((patch, rev) => {
      if (!current()) return
      this.deps.onPanel({ tabId: id, patch, rev })
      if (patch.limits) this.sharePlanLimits(id, patch.limits)
    })
    session.onRemote((info) => {
      if (current()) this.patch(id, { remote: info })
    })
    session.onCommands((commands) => this.deps.onCommands({ tabId: id, commands }))
    session.onSession(() => {
      if (current()) this.rememberSession(id, session)
    })
    session.onStatus((status) => {
      if (!current()) return
      const patch: Partial<TabState> = { status }
      if (session.error !== undefined) patch.error = session.error
      // A start that never made an agent never reached the conversation:
      // the same one can be tried again. So can a session whose agent is not
      // logged in, conversation or not — once the user logs in it will go.
      const tab = this.tabs.find((t) => t.id === id)
      const notLoggedIn =
        session.error !== undefined && classifyStartFailure(session.error) === 'not-logged-in'
      patch.canRetry =
        status === 'error' && ((!session.launched && Boolean(tab?.lastSessionId)) || notLoggedIn)
      if (status === 'waiting' || status === 'idle') {
        if (this.activeId !== id) patch.badge = true
      }
      // A turn ended: the record is there now for a title that could not be written before.
      if (status === 'idle' && tab && this.titleOwed.has(id)) this.writeTitle(tab)
      const was = this.lastStatus.get(id)
      this.lastStatus.set(id, status)

      this.patch(id, patch)
      this.rememberSession(id, session)
      const event: StatusEvent = { tabId: id, status }
      // Only a turn that ran and ended counts as finished.
      if (status === 'idle' && (was === 'busy' || was === 'waiting')) event.finished = true
      if (session.error !== undefined) event.error = session.error
      const attention = attentionFrom(session.items, status)
      if (attention) event.attention = attention
      this.deps.onStatus(event)
    })
  }

  /**
   * The plan's windows belong to the account, so what one tab learns holds
   * for every tab — including those whose agent has not started and so
   * cannot ask.
   */
  private sharePlanLimits(from: TabId, limits: PanelData['limits']): void {
    if (!limits.fiveHour && !limits.sevenDay) return
    const tab = this.tabs.find((t) => t.id === from)
    // A server chat's limits are its server account's: they say nothing of a local one.
    if (!tab || tab.server) return
    const account = accountOf(tab)
    this.planLimits.set(account, limits)
    this.deps.accounts?.noteLimits?.(account, limits)
    for (const [tabId, seed] of this.previews) {
      const other = this.tabs.find((t) => t.id === tabId)
      if (!other || other.server || accountOf(other) !== account) continue
      const patch = seed.collector.setLimits(limits)
      this.deps.onPanel({ tabId, patch, rev: seed.collector.rev })
    }
  }

  private rememberSession(id: TabId, session: AgentSession): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    // Stage 6: the relay's id of a server chat goes to tabs.json as soon as it is known.
    const relayId = tab.server ? session.relaySessionId : null
    let changed = false
    if (tab.server && relayId && tab.server.relaySessionId !== relayId) {
      tab.server = { ...tab.server, relaySessionId: relayId }
      changed = true
    }
    const sessionId = session.sessionId
    if (sessionId && tab.lastSessionId !== sessionId) {
      tab.lastSessionId = sessionId
      changed = true
      // A chat named before its conversation had an id, or carried into a new one.
      if (tab.titleCustom) this.writeTitle(tab)
    }
    if (!changed) return
    this.persist()
    this.emit()
  }

  // -------------------------------------------------------------- plumbing

  /** The active chat, here and in layout.json. */
  private setActiveId(id: TabId | null): void {
    this.activeId = id
    this.deps.layout.setActive(id)
  }

  private emitRibbon(id: TabId, changes: RibbonChange[]): void {
    if (changes.length === 0) return
    const rev = nextRibbonRev()
    this.ribbonRevs.set(id, rev)
    this.deps.onRibbon({ tabId: id, changes, rev })
  }

  private emitWholePanel(id: TabId, snapshot: PanelSnapshot): void {
    this.deps.onPanel({ tabId: id, patch: { ...snapshot.data }, rev: snapshot.rev })
  }

  private track(work: Promise<unknown>): void {
    const tracked = work.catch(() => undefined).finally(() => this.pending.delete(tracked))
    this.pending.add(tracked)
  }

  private patch(id: TabId, patch: Partial<TabState>): TabState | undefined {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return undefined
    Object.assign(tab, patch)
    this.emit()
    return { ...tab }
  }

  private persist(): void {
    saveTabs(
      this.deps.storeDir,
      this.tabs.map((tab) => ({
        id: tab.id,
        cwd: tab.cwd,
        title: tab.title,
        ...(tab.titleCustom ? { titleCustom: true as const } : {}),
        overrides: tab.overrides,
        ...(tab.lastSessionId ? { lastSessionId: tab.lastSessionId } : {}),
        ...(tab.autonomy ? { autonomy: tab.autonomy } : {}),
        ...(tab.server ? { server: tab.server } : {}),
        ...(tab.accountId ? { accountId: tab.accountId } : {})
      }))
    )
  }

  private emit(): void {
    this.deps.onChanged(this.list())
  }
}
