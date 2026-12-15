import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EnvironmentReport, HistoryHit, HotkeyRegistration, SessionSummary } from '../../shared/types'
import { useAppStore } from '../state/useAppStore'
import { startLayoutSync } from '../state/layoutSync'
import { MAX_PANES, buildSidebar, chatOrder, nextPanes } from '../chat/sidebarModel'
import { SplitView } from './SplitView'
import { dropOnPane, type DropPayload, type DropWhere } from './paneOps'
import { openAndPlace } from './dropSession'
import { rereadHistory, restartChat } from './restartChat'
import { requestReload } from './reloadSession'
import { fileIndexAsk, fileIndexKept } from './fileIndexPolicy'
import { SetupTitleBar, TitleBar } from '../components/TitleBar'
import { Sidebar } from '../components/sidebar/Sidebar'
import { ChatPane, type PanelRequest } from '../components/ChatPane'
import { useVoiceHotkey } from '../voice/useVoiceHotkey'
import { toggleVoice } from '../voice/voiceStore'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { SetupScreen } from '../components/SetupScreen'
import { SettingsScreen } from '../components/SettingsScreen'
import { CommandPalette } from '../components/CommandPalette'
import { TemplateManager } from '../components/templates/TemplateManager'
import { HarvestSheet, templatesCount } from '../components/templates/HarvestSheet'
import { useTemplates } from '../state/useTemplates'
import { historyToLoad } from '../palette/history'
import { withMention } from '../palette/files'
import { withCommand } from '../palette/commands'
import { HISTORY_TEXT_MIN } from '../palette/historyText'
import { fold } from '../palette/rank'
import type { PaletteContext, PaletteRunner, PaletteSection } from '../palette/types'
import { withLocalCommands } from '../../shared/commandFilter'
import { projectKey, projectName } from '../../shared/projects'
import { startersFor } from '../input/starters'
import { UpdateBanner } from '../components/UpdateBanner'
import { ServersSheet, type ServersSheetMode } from '../components/servers/ServersSheet'
import { SshPromptDialog } from '../components/servers/SshPromptDialog'
import { useSshPrompts } from '../components/servers/sshPromptQueue'
import { compactNow } from '../input/slash'
import { reasonOf } from '../ui/StateView'
import { actionKeys, paletteActionKeepsFocus, resolveAppShortcut, tabAtTarget, type AppActionId } from './shortcuts'
import { newChatWithAccount, useAccounts } from '../accounts/useAccounts'
import './App.css'

/** A failed first read of the tabs is asked once more after this long. */
const TABS_RETRY_MS = 500

/** The map without one key; the same object when the key is not there. */
function without(all: Record<string, string>, id: string): Record<string, string> {
  if (!(id in all)) return all
  const { [id]: _gone, ...rest } = all
  return rest
}

/**
 * e2e only: the first pane of a split throws while drawing (preload reads the
 * flag under the test seams). Only in a split: a lone pane that throws from
 * the start leaves no window to drive and no second pane to see alive.
 * Rendered only under `__QCLOD_TEST_SEAMS__`, so a release drops it whole.
 */
function ThrowInPane(): null {
  if (window.qclod.throwInPane) throw new Error('e2e: render error in a pane')
  return null
}

/**
 * The window: projects and their chats on the left, the conversation beside them.
 *
 * Owns the shortcuts, the sidebar and the settings screen; each conversation
 * is a ChatPane, with its own right-hand panel.
 */
export function App(): JSX.Element {
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** The section the settings open on, when something asked for one («Настройки голоса»). */
  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined)
  /** этап 7: the templates sheet; initialBody — «Сохранить черновик как шаблон». */
  const [templatesSheet, setTemplatesSheet] = useState<{
    initialBody?: string
    notice?: string
    /** 1.1.0: the starters only; `newStarter` — the editor on a new one for `project`. */
    starters?: true
    newStarter?: true
    project?: string
  } | null>(null)
  /** этап 7: «Собрать мои шаблоны». */
  const [harvestOpen, setHarvestOpen] = useState(false)
  /**
   * A templates sheet that closes into the other one («Собрать» from the
   * manager, the manager after saving) has no opener left: the next sheet
   * focuses itself, and the input must not take the focus from under it.
   */
  const sheetOpen = useRef(false)
  sheetOpen.current = templatesSheet !== null || harvestOpen
  const [version, setVersion] = useState('')
  const [hotkey, setHotkey] = useState<HotkeyRegistration | null>(null)
  const [focusToken, setFocusToken] = useState(0)
  /** Where focus goes when a closed sheet's opener is gone: the active tab's input. */
  const focusComposer = useCallback(() => setFocusToken((n) => n + 1), [])
  const focusAfterSheet = useCallback(() => {
    if (!sheetOpen.current) focusComposer()
  }, [focusComposer])
  const [environment, setEnvironment] = useState<EnvironmentReport | null>(null)
  const [setupDismissed, setSetupDismissed] = useState(false)
  /**
   * Set by the first report that was not ready. The screen then stays until
   * «Начать работу», so finishing step 2 is seen rather than skipped past.
   */
  const [setupNeeded, setSetupNeeded] = useState(false)
  /** Ctrl+K, open: kept to one section or not; `n` tells one opening from the next. */
  const [palette, setPalette] = useState<{ scope?: PaletteSection; n: number } | null>(null)
  /** Stage 6: the servers' sheet — a new chat on a server — and the questions ssh asks, in order. */
  const [serversSheet, setServersSheet] = useState<ServersSheetMode | null>(null)
  const [sshPrompt, answerSshPrompt] = useSshPrompts()
  const servers = useAppStore((s) => s.servers)
  // Учётки: Ctrl+K «Новый чат с учёткой …».
  const accountsView = useAccounts()
  const connectSteps = useAppStore((s) => s.connectSteps)
  /** этап 7: Ctrl+K «В разговорах» — the latest answer of the search over past conversations. */
  const [historyText, setHistoryText] = useState<{ query: string; hits: HistoryHit[]; pending: boolean } | null>(null)
  const historyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** What is typed in Ctrl+K: the search starts after 300 ms of quiet, from 3 characters. */
  const onPaletteQuery = useCallback((raw: string): void => {
    if (historyTimer.current) clearTimeout(historyTimer.current)
    historyTimer.current = null
    const text = raw.trim()
    const needle = fold(text)
    if (needle.length < HISTORY_TEXT_MIN || /^[>@]/.test(text)) {
      setHistoryText(null)
      return
    }
    setHistoryText((prev) => (prev && prev.query === needle && !prev.pending ? prev : { query: needle, hits: [], pending: true }))
    historyTimer.current = setTimeout(() => {
      const done = (hits: HistoryHit[]): void =>
        setHistoryText((cur) => (cur && cur.query === needle ? { query: needle, hits, pending: false } : cur))
      window.qclod.historySearch(text).then(done, () => done([]))
    }, 300)
  }, [])
  // A closed palette forgets its search.
  useEffect(() => {
    if (palette) return
    if (historyTimer.current) clearTimeout(historyTimer.current)
    historyTimer.current = null
    setHistoryText(null)
  }, [palette])
  /** Ctrl+W was pressed once on a working tab; a second press within 3 s closes it. */
  const [closeGuardTab, setCloseGuardTab] = useState<string | null>(null)
  const closeGuardTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /**
   * The last Ctrl+\: the active pane opens or closes its own panel. The
   * number tells a new request from an old one.
   */
  const [panelRequest, setPanelRequest] = useState<PanelRequest | null>(null)
  const togglePanel = useCallback((): void => {
    const tabId = useAppStore.getState().activeTabId
    if (tabId) setPanelRequest((was) => ({ tabId, n: (was?.n ?? 0) + 1 }))
  }, [])

  /** A check is under way: «Проверить снова» says so and waits. */
  const [checking, setChecking] = useState(false)
  /** Why the last check could not run; the setup screen says so in one line. */
  const [checkError, setCheckError] = useState<string | null>(null)
  const recheck = useCallback((): void => {
    setChecking(true)
    window.qclod
      .checkEnvironment()
      .then(
        (report) => {
          setCheckError(null)
          setEnvironment(report)
          if (!report.ready) setSetupNeeded(true)
        },
        // A check that could not run changes nothing: the last report stays, and the reason is shown.
        (err) => {
          console.warn('[setup] check failed:', reasonOf(err))
          setCheckError(reasonOf(err))
        }
      )
      .finally(() => setChecking(false))
  }, [])

  // Checked once at start: without Claude Code on the machine there is nothing
  // to drive, and finding that out by typing a message is a poor welcome.
  useEffect(recheck, [recheck])
  const paneTabIds = useAppStore((s) => s.paneTabIds)
  const paneWidths = useAppStore((s) => s.paneWidths)
  const setPanes = useAppStore((s) => s.setPanes)
  const setPaneWidths = useAppStore((s) => s.setPaneWidths)
  // Main keeps the layout; the window follows it and writes its pane changes back.
  useEffect(() => startLayoutSync(useAppStore, window.qclod), [])
  const split = paneTabIds.length > 1

  /** A click on a pane: it becomes the one everything acts on, and no pane moves. */
  const focusPane = useCallback((id: string): void => {
    const state = useAppStore.getState()
    if (state.activeTabId === id) return
    state.focusPane(id)
    void window.qclod.activateTab(id)
    setFocusToken((n) => n + 1)
  }, [])

  /** Sets the panes; when that changes the active chat, main is told, as with a click. */
  const applyPanes = useCallback(
    (ids: string[]): void => {
      const { activate } = nextPanes(useAppStore.getState(), ids)
      setPanes(ids)
      if (activate) void window.qclod.activateTab(activate)
    },
    [setPanes]
  )

  /**
   * Closes the split down to the active pane; with one pane, opens beside it
   * the next chat of the sidebar's order that is not shown, and moves there.
   */
  const toggleSplit = useCallback((): void => {
    const state = useAppStore.getState()
    if (state.paneTabIds.length > 1) {
      applyPanes([state.activeTabId])
      return
    }
    const order = chatOrder(buildSidebar(state.tabs, state.layout.projects, state.historyByProject, state.servers))
    const at = order.indexOf(state.activeTabId)
    const other = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at))].find(
      (id) => id !== state.activeTabId && !state.paneTabIds.includes(id)
    )
    if (!other) return
    applyPanes([state.activeTabId, other])
    focusPane(other)
  }, [applyPanes, focusPane])

  /** The panes as drawn: before any tab is known, the active id alone. */
  const shownPanes = useCallback((): string[] => {
    const state = useAppStore.getState()
    return state.paneTabIds.length > 0 ? state.paneTabIds : [state.activeTabId]
  }, [])

  /** `id` let go on pane `index` of the row `before`: it takes its place there and is the active one. */
  const placeDropped = useCallback(
    (before: string[], id: string, index: number, where: DropWhere): void => {
      const next = dropOnPane(before, id, index, where)
      // On itself, or beside a full row: nothing at all changes.
      if (next === before) return
      applyPanes(next)
      focusPane(id)
    },
    [applyPanes, focusPane]
  )

  /**
   * A drop on the split. A chat moves or comes in (paneOps.dropOnPane). A past
   * conversation is opened first, then put where it was let go — into the row
   * as it was at the drop, whatever main made of the opening meanwhile.
   */
  const dropOnSplit = useCallback(
    (index: number, where: DropWhere, payload: DropPayload): void => {
      const before = shownPanes()
      if (payload.kind === 'chat') {
        if (!useAppStore.getState().tabs.some((t) => t.id === payload.tabId)) return
        placeDropped(before, payload.tabId, index, where)
        return
      }
      // A full row has no room beside a pane: nothing is opened for nowhere.
      if (before.length >= MAX_PANES && where !== 'replace') return
      // Placed only once its chat is in the tab list, whichever of main's messages comes first.
      void openAndPlace({
        store: useAppStore,
        open: () => window.qclod.openProjectSession(payload.cwd, payload.sessionId, payload.title),
        place: (id) => placeDropped(before, id, index, where)
      })
    },
    [shownPanes, placeDropped]
  )
  const settings = useAppStore((s) => s.settings)
  const tabs = useAppStore((s) => s.tabs)
  const activeTabId = useAppStore((s) => s.activeTabId)
  const fileIndexByTab = useAppStore((s) => s.fileIndexByTab)
  const commandsByTab = useAppStore((s) => s.commandsByTab)
  const hasDraft = useAppStore((s) => (s.draftByTab[s.activeTabId] ?? '').trim() !== '')
  const localTerminalName = useMemo(() => {
    const t = tabs.find((x) => x.id === activeTabId)
    return t && !t.server ? projectName(t.cwd) : undefined
  }, [tabs, activeTabId])
  const activeOnServer = tabs.some((x) => x.id === activeTabId && x.server !== undefined)
  const templates = useTemplates()
  // 1.1.0: an empty chat's starters lead the templates of Ctrl+K.
  const activeChatEmpty = useAppStore((s) => (s.ribbonByTab[s.activeTabId]?.length ?? 0) === 0)
  const activeProject = useMemo(() => {
    const t = tabs.find((x) => x.id === activeTabId)
    return t ? projectKey(t.cwd, t.server?.hostId) : undefined
  }, [tabs, activeTabId])
  const paletteStarters = useMemo(
    () => (activeChatEmpty && activeProject !== undefined ? startersFor(templates, activeProject) : []),
    [activeChatEmpty, activeProject, templates]
  )
  const panelByTab = useAppStore((s) => s.panelByTab)
  const layout = useAppStore((s) => s.layout)
  const historyByProject = useAppStore((s) => s.historyByProject)
  const loadProjectHistory = useAppStore((s) => s.loadProjectHistory)
  const sidebar = useMemo(
    () => buildSidebar(tabs, layout.projects, historyByProject, servers),
    [tabs, layout.projects, historyByProject, servers]
  )
  const sidebarOpen = !layout.sidebarCollapsed
  // 1.1.0: the projects a starter can be tied to; a server's folder says which server.
  const starterProjects = useMemo(
    () =>
      sidebar.map((p) => ({
        key: p.key,
        name: p.remote ? `${p.name} — ${p.remote.label}` : p.name,
        path: p.cwd
      })),
    [sidebar]
  )

  // «Прошлые чаты в боковой панели» (off by default): without it nothing is read until the search asks.
  const sidebarPast = settings?.sidebarPast ?? false
  // A project's past conversations are asked for the first time it is shown open.
  useEffect(() => {
    if (!sidebarPast) return
    for (const project of sidebar) {
      if (!project.collapsed && project.past === null) loadProjectHistory(project.cwd, false, project.remote?.hostId)
    }
  }, [sidebar, loadProjectHistory, sidebarPast])

  const setSettings = useAppStore((s) => s.setSettings)
  const setTabs = useAppStore((s) => s.setTabs)
  const setActiveTabId = useAppStore((s) => s.setActiveTabId)
  const setRibbon = useAppStore((s) => s.setRibbon)
  const applyRibbon = useAppStore((s) => s.applyRibbon)
  const applyPanel = useAppStore((s) => s.applyPanel)
  const setPanelSnapshot = useAppStore((s) => s.setPanelSnapshot)
  const setFileIndex = useAppStore((s) => s.setFileIndex)

  /** Why the settings could not be read; the settings sheet shows it with «Повторить». */
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const loadSettings = useCallback((): void => {
    setSettingsError(null)
    window.qclod.getSettings().then(setSettings, (err) => setSettingsError(reasonOf(err)))
  }, [setSettings])

  useEffect(() => {
    loadSettings()
    // Neither read is fatal. The tabs are asked once more and also arrive by
    // their push; without a version the settings sheet leaves it out.
    let tabsRetry: ReturnType<typeof setTimeout> | undefined
    window.qclod.listTabs().then(setTabs, () => {
      tabsRetry = setTimeout(() => window.qclod.listTabs().then(setTabs, () => undefined), TABS_RETRY_MS)
    })
    window.qclod.appVersion().then(setVersion, () => setVersion(''))
    // The title bar only hints with it; the settings sheet reports a failure itself.
    window.qclod.hotkeyStatus().then(setHotkey, () => setHotkey(null))

    const unsubscribers = [
      window.qclod.onSettingsChanged(setSettings),
      window.qclod.onTabsChanged(setTabs),
      window.qclod.onActivateTab((id) => setActiveTabId(id)),
      window.qclod.onRibbon((event) => applyRibbon(event.tabId, event.changes, event.rev)),
      window.qclod.onPanel((event) => applyPanel(event.tabId, event.patch, event.rev)),
      // The list is live: a plugin installed mid-session changes it.
      window.qclod.onCommandsChanged((event) =>
        useAppStore.getState().setCommands(event.tabId, event.commands)
      ),
      // Stage 6: the servers, their checklists, ssh's questions.
      window.qclod.onServersChanged((list) => useAppStore.getState().setServers(list)),
      window.qclod.onConnectProgress((e) => useAppStore.getState().setConnectSteps(e.hostId, e.steps))
    ]
    window.qclod.listServers().then(
      (list) => useAppStore.getState().setServers(list),
      () => undefined
    )
    return () => {
      clearTimeout(tabsRetry)
      for (const off of unsubscribers) off()
    }
  }, [loadSettings, setSettings, setTabs, setActiveTabId, applyRibbon, applyPanel])

  /**
   * Asks for a tab's whole panel. Events alone are not enough: a reloaded
   * window, or one that opened after the session started, has missed the ones
   * that filled it. The main process also asks for live MCP state, which
   * follows as an event.
   */
  const loadPanel = useCallback(
    (id: string): void => {
      void window.qclod.panel(id).then((snapshot) => setPanelSnapshot(id, snapshot))
    },
    [setPanelSnapshot]
  )

  // On mount and on every switch, for both panes.
  useEffect(() => {
    if (activeTabId) loadPanel(activeTabId)
  }, [activeTabId, loadPanel])
  useEffect(() => {
    for (const id of paneTabIds) loadPanel(id)
  }, [paneTabIds, loadPanel])

  const toggleSidebar = useCallback((): void => {
    void window.qclod.setLayout({ sidebarCollapsed: !useAppStore.getState().layout.sidebarCollapsed })
  }, [])

  const toggleProject = useCallback(
    (cwd: string, collapsed: boolean, hostId?: string): void => {
      void window.qclod.setLayout({ projectCollapsed: { cwd, collapsed, ...(hostId ? { hostId } : {}) } })
      if (!collapsed && sidebarPast) loadProjectHistory(cwd, false, hostId)
    },
    [loadProjectHistory, sidebarPast]
  )

  /**
   * Ctrl+K: the search over everything; Ctrl+H and /resume: the same kept to
   * the past conversations. Opening reads the history of the projects nobody
   * asked about yet. Ctrl+K on an open palette closes it; Ctrl+H there opens it
   * afresh, kept to the past ones (the chip may have been taken off meanwhile).
   */
  const togglePalette = useCallback((scope?: PaletteSection): void => {
    const was = paletteRef.current
    if (was && scope === undefined) {
      setFocusToken((n) => n + 1)
      return setPalette(null)
    }
    const state = useAppStore.getState()
    const sidebarNow = buildSidebar(state.tabs, state.layout.projects, state.historyByProject, state.servers)
    for (const p of historyToLoad(sidebarNow)) state.loadProjectHistory(p.cwd, false, p.hostId)
    setPalette({ ...(scope === undefined ? {} : { scope }), n: (was?.n ?? 0) + 1 })
  }, [])

  /** Shift+Tab walks the everyday modes; «без проверок» is not on the ring. */
  const cycleMode = useCallback((): void => {
    if (!activeTabId) return
    // «Авто-да» is not on it either: one stray key must not turn the asking off.
    const ring = ['default', 'acceptEdits', 'plan'] as const
    const current = useAppStore.getState().panelByTab[activeTabId]?.permissionMode ?? 'default'
    const at = ring.indexOf(current as (typeof ring)[number])
    void window.qclod.setPermissionMode(activeTabId, ring[(at + 1) % ring.length]!)
  }, [activeTabId])

  const activate = useCallback(
    (id: string) => {
      setActiveTabId(id)
      void window.qclod.activateTab(id)
    },
    [setActiveTabId]
  )

  /** A past conversation opens in a new tab through the same resume path a restart uses. */
  const openSession = useCallback(
    (fromTabId: string, session: SessionSummary): void => {
      void window.qclod.openHistory(fromTabId, session.id, session.title).then((tab) => {
        if (tab) activate(tab.id)
      })
    },
    [activate]
  )

  /** A new chat in this folder; without one, the folder is asked for first. */
  const newChat = useCallback(
    (cwd?: string, hostId?: string): void => {
      // A folder on a server: a chat there at once (stage 6).
      if (cwd && hostId) {
        // Not opened — the server is not on line, or the call failed: its checklist
        // connects and opens the folder after, and says why when it cannot.
        const viaChecklist = (): void => setServersSheet({ kind: 'connect', hostId, path: cwd })
        window.qclod.openServerFolder(hostId, cwd).then(
          (tab) => (tab ? activate(tab.id) : viaChecklist()),
          (err: unknown) => {
            console.warn('[servers] чат на сервере не открылся:', reasonOf(err))
            viaChecklist()
          }
        )
        return
      }
      const create = (folder: string): void => {
        void window.qclod.createTab(folder).then((tab) => {
          if (tab) activate(tab.id)
        })
      }
      if (cwd) return create(cwd)
      void window.qclod.pickFolder().then((picked) => {
        if (picked) create(picked)
      })
    },
    [activate]
  )

  /** A past conversation from the sidebar: its own chat, or the open one that already holds it. */
  const openPast = useCallback(
    (cwd: string, session: SessionSummary, hostId?: string): void => {
      window.qclod.openProjectSession(cwd, session.id, session.title, hostId).then(
        (tab) => {
          if (tab) activate(tab.id)
        },
        (err: unknown) => console.warn('[sidebar] разговор не открылся:', reasonOf(err))
      )
    },
    [activate]
  )

  /** Closes a chat; its conversation then belongs under «Прошлые», so the project's history is read again. */
  const closeChat = useCallback(
    (id: string): void => {
      const cwd = useAppStore.getState().tabs.find((t) => t.id === id)?.cwd
      // Read again only where it is shown or was read already (rereadHistory).
      void window.qclod.closeTab(id).then(() => rereadHistory(cwd))
    },
    []
  )

  const clearCloseGuard = useCallback((): void => {
    if (closeGuardTimer.current) clearTimeout(closeGuardTimer.current)
    closeGuardTimer.current = null
    setCloseGuardTab(null)
  }, [])
  useEffect(() => () => {
    if (closeGuardTimer.current) clearTimeout(closeGuardTimer.current)
  }, [])
  // The warning is about one tab; switching away forgets it.
  useEffect(clearCloseGuard, [activeTabId, clearCloseGuard])

  /** Ctrl+W: a working tab asks for a second press, so a stray key cannot kill a run. */
  const closeActiveTab = useCallback((): void => {
    const state = useAppStore.getState()
    const tab = state.tabs.find((t) => t.id === state.activeTabId)
    if (!tab) return
    const working = tab.status === 'busy' || tab.status === 'waiting'
    if (working && closeGuardTimer.current === null) {
      setCloseGuardTab(tab.id)
      closeGuardTimer.current = setTimeout(clearCloseGuard, 3000)
      return
    }
    clearCloseGuard()
    closeChat(tab.id)
  }, [clearCloseGuard, closeChat])

  const newSession = useCallback((): void => {
    const id = useAppStore.getState().activeTabId
    // A new session, its own panel, and the project's history read again.
    if (id) void restartChat(id)
  }, [])

  /** «Перезапустить сессию»: the same conversation in a new process; a working agent asks first. */
  const restartSession = useCallback((): void => {
    const id = useAppStore.getState().activeTabId
    if (id) requestReload(id)
  }, [])

  /**
   * The one place every shortcut and every Ctrl+K row ends up. `at` is Ctrl+1…9's
   * index, or the object of an action a later stage adds (a server's id, этап 6).
   */
  const runAction = useCallback(
    (id: AppActionId, at?: number | string): void => {
      const state = useAppStore.getState()
      // The sidebar's order, top to bottom: what the person sees.
      const order = chatOrder(buildSidebar(state.tabs, state.layout.projects, state.historyByProject, state.servers))
      const here = order.indexOf(state.activeTabId)
      const step = (delta: number): void => {
        if (order.length < 2 || here < 0) return
        activate(order[(here + delta + order.length) % order.length]!)
      }
      switch (id) {
        case 'newTab':
          return newChat()
        case 'closeTab':
          return closeActiveTab()
        case 'nextTab':
          return step(1)
        case 'prevTab':
          return step(-1)
        case 'tabAt': {
          const target = tabAtTarget(order, typeof at === 'number' ? at : undefined)
          if (target) activate(target)
          return
        }
        case 'actions':
          return togglePalette()
        case 'settings':
          return setSettingsOpen(true)
        case 'history':
          return togglePalette('history')
        case 'togglePanel':
          return togglePanel()
        case 'toggleSidebar':
          return toggleSidebar()
        case 'toggleSplit':
          return toggleSplit()
        case 'restart':
          return restartSession()
        case 'newSession':
          return newSession()
        case 'compact':
          if (state.activeTabId) compactNow(state.activeTabId)
          return
        case 'cycleMode':
          return cycleMode()
        case 'zoomIn':
          return void window.qclod.zoom('in')
        case 'zoomOut':
          return void window.qclod.zoom('out')
        case 'zoomReset':
          return void window.qclod.zoom('reset')
        case 'reload':
          return void window.qclod.reloadWindow()
        case 'voice':
          // A short press on the active pane: start, or stop (этап 5).
          if (state.activeTabId) toggleVoice(state.activeTabId)
          return
        case 'openServerFolder': {
          // A new chat on that server: its folder picker, connecting first when it is not on line.
          if (typeof at !== 'string') return setServersSheet({ kind: 'picker' })
          const server = state.servers.find((s) => s.id === at)
          if (!server) return
          return setServersSheet(server.state === 'online' ? { kind: 'folder', hostId: at } : { kind: 'connect', hostId: at })
        }
        case 'openLocalTerminal': {
          // A local chat's terminal opens under the active chat.
          const tab = state.tabs.find((t) => t.id === state.activeTabId)
          if (!tab || tab.server) return
          state.setTerminalShown(tab.id, true)
          return
        }
        case 'openServerTerminal': {
          // The server's terminal (task 26) opens under a chat on that server: the active one, else
          // the first; with no chat there yet, a folder is picked first.
          if (typeof at !== 'string') return
          const onServer = state.tabs.filter((t) => t.server?.hostId === at)
          const tab = onServer.find((t) => t.id === state.activeTabId) ?? onServer[0]
          if (!tab) return setServersSheet({ kind: 'connect', hostId: at })
          if (tab.id !== state.activeTabId) activate(tab.id)
          state.setTerminalShown(tab.id, true)
          return
        }
        case 'templates':
          return setTemplatesSheet({})
        case 'saveDraftAsTemplate': {
          const draft = state.draftByTab[state.activeTabId] ?? ''
          if (draft.trim() === '') return
          return setTemplatesSheet({ initialBody: draft })
        }
        case 'harvestTemplates':
          setTemplatesSheet(null)
          return setHarvestOpen(true)
        case 'starterPrompts':
          return setTemplatesSheet({ starters: true })
      }
    },
    [activate, newChat, closeActiveTab, togglePalette, togglePanel, toggleSidebar, toggleSplit, restartSession, newSession, cycleMode]
  )

  /** What a Ctrl+K row does; the palette has closed by then, and focus goes back to the input. */
  const paletteRun = useMemo((): PaletteRunner => {
    const intoDraft = (edit: (draft: string) => string): void => {
      const state = useAppStore.getState()
      if (state.activeTabId) state.setDraft(state.activeTabId, edit(state.draftByTab[state.activeTabId] ?? ''))
    }
    const focused =
      <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A): void => {
        focusComposer()
        fn(...args)
      }
    return {
      activateChat: focused(activate),
      openProject: focused((cwd: string, hostId?: string) => newChat(cwd, hostId)),
      openSession: focused(openPast),
      insertMention: focused((path: string) => intoDraft((draft) => withMention(draft, path))),
      insertCommand: focused((name: string) => intoDraft((draft) => withCommand(draft, name))),
      insertTemplate: focused((body: string) => {
        const state = useAppStore.getState()
        if (state.activeTabId) state.requestComposerInsert(state.activeTabId, body)
      }),
      // A server's folder picker or terminal takes focus itself (R2): the input line must not.
      runAction: (id: AppActionId, arg?: string) => {
        if (!paletteActionKeepsFocus(id)) focusComposer()
        runAction(id, arg)
      },
      openLayer: (layer) => {
        const state = useAppStore.getState()
        if (state.activeTabId) state.setPaneLayer(state.activeTabId, layer)
      },
      loadHistory: (cwd, hostId) => loadProjectHistory(cwd, false, hostId),
      // The active chat's folder when it is a local one; else the folder is asked for.
      newChatWithAccount: focused((accountId: string) => {
        const state = useAppStore.getState()
        const tab = state.tabs.find((t) => t.id === state.activeTabId)
        if (tab && !tab.server && !tab.missingCwd) return newChatWithAccount(tab.cwd, accountId, activate)
        void window.qclod.pickFolder().then((picked) => {
          if (picked) newChatWithAccount(picked, accountId, activate)
        })
      })
    }
  }, [activate, newChat, openPast, runAction, focusComposer, loadProjectHistory])

  /** What Ctrl+K searches, live while it is open: a history read that lands shows at once. */
  const paletteCtx = useMemo(
    (): PaletteContext | null =>
      palette && {
        sidebar,
        activeTabId,
        files: fileIndexByTab[activeTabId] ?? [],
        filesPending: fileIndexByTab[activeTabId] === undefined,
        commands: withLocalCommands(commandsByTab[activeTabId] ?? []),
        servers,
        accounts: accountsView.accounts,
        templates,
        starters: paletteStarters,
        hasDraft,
        ...(localTerminalName !== undefined ? { localTerminal: localTerminalName } : {}),
        ...(activeOnServer ? { serverChat: true } : {}),
        historyText,
        onQuery: onPaletteQuery,
        run: paletteRun
      },
    [palette, sidebar, activeTabId, fileIndexByTab, commandsByTab, servers, templates, paletteStarters, hasDraft, localTerminalName, activeOnServer, historyText, onPaletteQuery, paletteRun, accountsView]
  )

  // Window-level shortcuts, by physical key. The handler is registered once and
  // reads the latest runAction through a ref.
  const runRef = useRef(runAction)
  runRef.current = runAction
  const paletteRef = useRef(palette)
  paletteRef.current = palette
  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      const hit = resolveAppShortcut(ev, window.qclod.platform)
      if (!hit) return
      // Always ours, so no default (Close Window, Reload…) sees the key.
      ev.preventDefault()
      // A held Ctrl+R must not reload again and again.
      if (hit.id === 'reload' && ev.repeat) return
      // With the palette open only Ctrl+K (to close it) and Ctrl+H (its history) run.
      if (paletteRef.current && hit.id !== 'actions' && hit.id !== 'history') return
      runRef.current(hit.id, hit.index)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Voice into the input (этап 5): Ctrl+Space in this window only; the menu's «Настройки голоса» opens «Голос».
  useVoiceHotkey({
    openSettings: () => {
      setSettingsSection('voice')
      setSettingsOpen(true)
    },
    focusField: focusComposer
  })
  // The Mac menu's «Настройки…» does what the key does.
  // 1.1.0: «Просмотр» asks for the VPN's settings (strict mode with no tunnel).
  useEffect(
    () =>
      window.qclod.onAppAction((id) => {
        if (id !== 'vpnSettings') return runRef.current(id)
        setSettingsSection('vpn')
        setSettingsOpen(true)
      }),
    []
  )

  // The file index backs @-mentions; it is per folder, so it is fetched once
  // per tab rather than on every keystroke.
  // A server tab's waits for the server and is asked again when it comes back on line (fileIndexPolicy).
  const activeServerState = useAppStore((s) => {
    const hostId = s.tabs.find((t) => t.id === s.activeTabId)?.server?.hostId
    return hostId ? (s.servers.find((x) => x.id === hostId)?.state ?? 'idle') : null
  })
  const lastServerState = useRef<{ tabId: string; state: string | null } | null>(null)
  useEffect(() => {
    const before = lastServerState.current
    lastServerState.current = { tabId: activeTabId, state: activeServerState }
    if (!activeTabId) return
    const cameOnline =
      activeServerState === 'online' && before?.tabId === activeTabId && before.state !== null && before.state !== 'online'
    if (!fileIndexAsk({ cached: fileIndexByTab[activeTabId] !== undefined, serverState: activeServerState, cameOnline })) return
    const tabId = activeTabId
    window.qclod.fileIndex(tabId).then(
      (paths) => {
        if (fileIndexKept(activeServerState, paths)) setFileIndex(tabId, paths)
      },
      () => undefined
    )
  }, [activeTabId, fileIndexByTab, setFileIndex, activeServerState])

  // The first tab the main process reports is the one to show.
  useEffect(() => {
    if (!activeTabId && tabs.length > 0) setActiveTabId(tabs[0]!.id)
  }, [tabs, activeTabId, setActiveTabId])

  /**
   * Asks for a tab's whole ribbon, once per tab for the life of this window.
   * A reloaded window, or one shown a tab for the first time, has missed the
   * events that built it. The snapshot and the events still in flight are
   * ordered by revision in the store, so whichever lands first, nothing is
   * shown twice or lost; after it, the events alone keep the tab current.
   */
  const ribbonsAsked = useRef(new Set<string>())
  // A closed tab is asked again if its id ever comes back.
  useEffect(() => {
    const open = new Set(tabs.map((t) => t.id))
    for (const id of ribbonsAsked.current) if (!open.has(id)) ribbonsAsked.current.delete(id)
  }, [tabs])
  /** Why a tab's ribbon could not be read, by tab; the pane shows it with «Повторить». */
  const [ribbonErrors, setRibbonErrors] = useState<Record<string, string>>({})
  const loadRibbon = useCallback(
    (id: string): void => {
      if (ribbonsAsked.current.has(id)) return
      ribbonsAsked.current.add(id)
      window.qclod.ribbon(id).then(
        (snapshot) => {
          setRibbon(id, snapshot)
          setRibbonErrors((all) => without(all, id))
        },
        (err) => setRibbonErrors((all) => ({ ...all, [id]: reasonOf(err) }))
      )
    },
    [setRibbon]
  )
  /** «Повторить» asks for the same ribbon again; the button goes, so focus goes to the input. */
  const retryRibbon = useCallback(
    (id: string): void => {
      setRibbonErrors((all) => without(all, id))
      ribbonsAsked.current.delete(id)
      loadRibbon(id)
      focusComposer()
    },
    [loadRibbon, focusComposer]
  )

  // On mount and on every switch, for both panes — as the panel is.
  useEffect(() => {
    if (activeTabId) loadRibbon(activeTabId)
  }, [activeTabId, loadRibbon])
  useEffect(() => {
    for (const id of paneTabIds) loadRibbon(id)
  }, [paneTabIds, loadRibbon])

  if (environment && setupNeeded && !setupDismissed) {
    // Settings open over the setup screen; closing them checks again, since
    // the agent path is what they were opened for.
    return (
      <>
        <SetupTitleBar />
        <SetupScreen
          report={environment}
          checking={checking}
          checkError={checkError}
          onRecheck={recheck}
          onDone={() => setSetupDismissed(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onServersOnly={() => {
            setSetupDismissed(true)
            setServersSheet({ kind: 'picker' })
          }}
        />
        {settingsOpen && (
          <SettingsScreen
            settings={settings}
            loadError={settingsError}
            onRetryLoad={loadSettings}
            version={version}
            models={[]}
            focusField="agentPath"
            onPatch={async (patch) => {
              const next = await window.qclod.setSettings(patch)
              setSettings(next)
              return next
            }}
            onClose={() => {
              setSettingsOpen(false)
              recheck()
            }}
          />
        )}
      </>
    )
  }

  return (
    <div className="app" data-testid="app-root">
      <TitleBar
        chatTitle={split ? null : (tabs.find((t) => t.id === activeTabId)?.title ?? null)}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={toggleSidebar}
        hotkey={hotkey}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleSplit={toggleSplit}
        splitOpen={split}
      />
      <UpdateBanner />
      <div className={`app-body${split ? ' app-split' : ''}`}>
        {sidebarOpen && (
          <Sidebar
            projects={sidebar}
            activeTabId={activeTabId}
            paneTabIds={paneTabIds}
            onActivate={activate}
            onClose={(id) => {
              clearCloseGuard()
              closeChat(id)
            }}
            onNewChat={newChat}
            onNewServerChat={() => setServersSheet({ kind: 'picker' })}
            onOpenPast={openPast}
            onToggleProject={toggleProject}
            onForget={(cwd, hostId) => void window.qclod.forgetProject(cwd, hostId)}
            onRetryPast={(cwd, hostId) => loadProjectHistory(cwd, false, hostId)}
            showPast={sidebarPast}
            details={settings?.sidebarDetails ?? false}
            onTogglePast={(show) => void window.qclod.setSettings({ sidebarPast: show }).then(setSettings)}
            onRenameChat={(id, title) => void window.qclod.updateTab(id, { title })}
            onRenamePast={(cwd, session, title) =>
              void window.qclod.renameProjectSession(cwd, session.id, title).then(() => rereadHistory(cwd))
            }
            onMoveChat={(id, beforeId) => void window.qclod.moveTab(id, beforeId)}
            onMoveProject={(key, beforeKey) => void window.qclod.moveProject(key, beforeKey)}
            onOpenVpnSettings={() => {
              setSettingsSection('vpn')
              setSettingsOpen(true)
            }}
            onOpenSearch={() => togglePalette()}
          />
        )}
        <SplitView
          panes={paneTabIds.length > 0 ? paneTabIds : [activeTabId]}
          widths={paneWidths}
          activeTabId={activeTabId}
          renderPane={(id, index) => (
            <ErrorBoundary scope="pane">
              {__QCLOD_TEST_SEAMS__ && split && index === 0 && <ThrowInPane />}
              <ChatPane
                tabId={id}
                focused={id === activeTabId}
                focusToken={focusToken}
                title={tabs.find((t) => t.id === id)?.title ?? ''}
                split={split}
                onUnsplit={() => applyPanes(shownPanes().filter((pane) => pane !== id))}
                // Clicking a pane makes it the one everything acts on, in place.
                onFocus={() => focusPane(id)}
                onCycleMode={cycleMode}
                onOpenHistory={() => togglePalette('history')}
                onOpenPalette={() => togglePalette()}
                onOpenServerChecklist={(hostId) => setServersSheet({ kind: 'status', hostId })}
                onOpenSession={openSession}
                onOpenStarters={(mode, project) =>
                  setTemplatesSheet(mode === 'new' ? { starters: true, newStarter: true, project } : { starters: true, project })
                }
                panelRequest={panelRequest}
                ribbonError={ribbonErrors[id] ?? null}
                onRetryRibbon={() => retryRibbon(id)}
                notice={
                  id === activeTabId && closeGuardTab === activeTabId
                    ? { testId: 'close-guard', text: `Агент работает — ${actionKeys('closeTab')} ещё раз закроет чат` }
                    : null
                }
              />
            </ErrorBoundary>
          )}
          onDrop={dropOnSplit}
          onResize={setPaneWidths}
          onFocus={focusPane}
        />
      </div>
      {palette && paletteCtx && (
        <CommandPalette
          key={palette.n}
          ctx={paletteCtx}
          {...(palette.scope === undefined ? {} : { initialScope: palette.scope })}
          onClose={() => setPalette(null)}
          onFocusLost={focusComposer}
        />
      )}
      {serversSheet && (
        <ServersSheet
          servers={servers}
          steps={connectSteps}
          initial={serversSheet}
          onClose={() => {
            setServersSheet(null)
            focusComposer()
          }}
          onOpened={(tab) => activate(tab.id)}
        />
      )}
      {templatesSheet && (
        <TemplateManager
          {...(templatesSheet.initialBody === undefined ? {} : { initialBody: templatesSheet.initialBody })}
          {...(templatesSheet.notice === undefined ? {} : { notice: templatesSheet.notice })}
          {...(templatesSheet.starters ? { initialFilter: 'starters' as const } : {})}
          {...(templatesSheet.newStarter ? { newStarter: true } : {})}
          projects={starterProjects}
          {...((templatesSheet.project ?? activeProject) === undefined
            ? {}
            : { currentProject: templatesSheet.project ?? activeProject })}
          onClose={() => setTemplatesSheet(null)}
          onHarvest={() => {
            setTemplatesSheet(null)
            setHarvestOpen(true)
          }}
          onFocusLost={focusAfterSheet}
        />
      )}
      {harvestOpen && (
        <HarvestSheet
          onClose={() => setHarvestOpen(false)}
          onSaved={(count) => {
            setHarvestOpen(false)
            setTemplatesSheet({ notice: `Сохранено: ${templatesCount(count)}.` })
          }}
          onFocusLost={focusAfterSheet}
        />
      )}
      {settingsOpen && (
        <SettingsScreen
          settings={settings}
          loadError={settingsError}
          onRetryLoad={loadSettings}
          version={version}
          models={(activeTabId ? panelByTab[activeTabId]?.models : undefined) ?? []}
          onPatch={async (patch) => {
            const next = await window.qclod.setSettings(patch)
            setSettings(next)
            return next
          }}
          {...(settingsSection !== undefined ? { initialSection: settingsSection } : {})}
          onClose={() => {
            setSettingsOpen(false)
            setSettingsSection(undefined)
          }}
          onFocusLost={focusComposer}
        />
      )}
      {/* Last and highest (R3): ssh may ask while the settings or Ctrl+K are open. */}
      {sshPrompt && <SshPromptDialog key={sshPrompt.promptId} prompt={sshPrompt} onAnswer={answerSshPrompt} />}
    </div>
  )
}
