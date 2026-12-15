import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { CHANNELS } from '../shared/channels'
import { resolveLookPlatform } from '../shared/platform'
import type { VoiceErrorCode, VoiceEvent, VoiceModelId, VoiceModelsSnapshot } from '../shared/voice'
import type { VpnCheck, VpnMode, VpnView } from '../shared/vpn'
import type { AccountLoginProgress, AccountsView } from '../shared/accounts'
import type {
  EnvironmentReport,
  LoginProgress,
  AppSettings,
  CommandInfo,
  HotkeyRegistration,
  LaunchOverrides,
  LayoutPatch,
  LayoutState,
  PanelEvent,
  PanelSnapshot,
  PermissionAnswer,
  PersistedTab,
  PlanDecision,
  PreparedImage,
  RendererErrorReport,
  ResolvedPath,
  RibbonEvent,
  SubagentSendResult,
  SubagentStopResult,
  RibbonSnapshot,
  SessionSummary,
  StatusEvent,
  TabId,
  TabState,
  TaskOutput,
  UpdateState,
  UserInput,
  // stage 6
  ConnectStep,
  FileSource,
  ServerEntry,
  ServerView,
  SshPrompt,
  SshPromptAnswer,
  FilePreview,
  ViewerContent,
  // этап 7
  CommitResult,
  GitFileDiff,
  GitStatus,
  HarvestOutcome,
  HarvestPreview,
  HistoryHit,
  PromptTemplate,
  TemplateDraft
} from '../shared/types'
import type { FsEntry } from '../shared/relayProtocol'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * One named wrapper per channel. `ipcRenderer` itself never crosses the
 * bridge, so the renderer can only reach what is listed here.
 */
const api = {
  /**
   * `process.platform` for the window: key labels, the Mac title bar. In dev
   * and e2e builds QCLOD_LOOK_PLATFORM=darwin|win32 shows the other system's
   * look (npm run dev:mac); a release build has no such branch.
   */
  platform: resolveLookPlatform(
    process.platform,
    __QCLOD_TEST_SEAMS__ ? process.env['QCLOD_LOOK_PLATFORM'] : undefined
  ),

  /**
   * e2e only (QCLOD_E2E_THROW_IN_PANE): false in a release build. Chromium on
   * Windows lowercases switch names, so the renderer sees
   * `--qclod_e2e_throw_in_pane`; the match ignores case.
   */
  throwInPane: __QCLOD_TEST_SEAMS__
    ? process.argv.some((arg) => arg.toUpperCase() === '--QCLOD_E2E_THROW_IN_PANE')
    : false,

  appVersion: (): Promise<string> => ipcRenderer.invoke(CHANNELS.appVersion),

  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(CHANNELS.settingsGet),
  setSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke(CHANNELS.settingsSet, patch),
  hotkeyStatus: (): Promise<HotkeyRegistration> => ipcRenderer.invoke(CHANNELS.hotkeyStatus),

  listTabs: (): Promise<TabState[]> => ipcRenderer.invoke(CHANNELS.tabsList),
  createTab: (cwd: string, overrides?: LaunchOverrides): Promise<TabState | null> =>
    ipcRenderer.invoke(CHANNELS.tabsCreate, cwd, overrides),
  closeTab: (id: TabId): Promise<void> => ipcRenderer.invoke(CHANNELS.tabsClose, id),
  activateTab: (id: TabId): Promise<void> => ipcRenderer.invoke(CHANNELS.tabsActivate, id),
  updateTab: (id: TabId, patch: Partial<PersistedTab>): Promise<TabState | undefined> =>
    ipcRenderer.invoke(CHANNELS.tabsUpdate, id, patch),
  /** A chat's place among the chats of its project: before `beforeId`, or last (null). False — nothing moved. */
  moveTab: (id: TabId, beforeId: TabId | null): Promise<boolean> => ipcRenderer.invoke(CHANNELS.tabsMove, id, beforeId),
  restartTab: (id: TabId): Promise<void> => ipcRenderer.invoke(CHANNELS.tabsRestart, id),
  retryTab: (id: TabId): Promise<void> => ipcRenderer.invoke(CHANNELS.tabsRetry, id),
  /** «Перезапустить сессию»: the same conversation in a new Claude Code process; false when nothing restarted. */
  reloadTab: (id: TabId): Promise<boolean> => ipcRenderer.invoke(CHANNELS.tabsReload, id),

  /** False when the tab could not take the message: it goes back to the input line. */
  send: (id: TabId, input: UserInput): Promise<boolean> =>
    ipcRenderer.invoke(CHANNELS.agentSend, id, input),
  /** Stops the turn; resolves with the messages that were waiting to be sent. */
  interrupt: (id: TabId): Promise<UserInput[]> => ipcRenderer.invoke(CHANNELS.agentInterrupt, id),
  /** The cancelled message, or null when it has already reached the agent or is gone. */
  cancelQueued: (tabId: TabId, id: string): Promise<UserInput | null> =>
    ipcRenderer.invoke(CHANNELS.agentQueueCancel, tabId, id),
  sendQueuedNow: (tabId: TabId, id: string): Promise<boolean> =>
    ipcRenderer.invoke(CHANNELS.agentQueueSendNow, tabId, id),
  setPermissionMode: (id: TabId, mode: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.agentPermissionMode, id, mode),
  setModel: (id: TabId, model: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.agentModel, id, model),

  setEffort: (id: TabId, level: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.agentEffort, id, level),
  /** Turns Remote Control on or off for a tab. */
  setRemote: (id: TabId, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.agentRemote, id, enabled),

  commands: (id: TabId): Promise<CommandInfo[]> => ipcRenderer.invoke(CHANNELS.agentCommands, id),
  /** The tab's whole ribbon with its revision — for a window catching up. */
  ribbon: (id: TabId): Promise<RibbonSnapshot> => ipcRenderer.invoke(CHANNELS.agentRibbon, id),
  /** The tab's whole panel with its revision; live MCP follows as an event. */
  panel: (id: TabId): Promise<PanelSnapshot> => ipcRenderer.invoke(CHANNELS.agentPanel, id),
  /** The end of a background task's output; null when this Claude Code cannot read it. */
  taskOutput: (id: TabId, taskId: string): Promise<TaskOutput | null> =>
    ipcRenderer.invoke(CHANNELS.agentTaskOutput, id, taskId),
  stopTask: (id: TabId, taskId: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.agentTaskStop, id, taskId),

  /** Claude Code in a console of its own, in the tab's folder. */
  openTerminal: (id: TabId): Promise<void> => ipcRenderer.invoke(CHANNELS.agentOpenTerminal, id),
  /** Windows voice typing (Win+H) into the focused field. */
  startVoice: (): Promise<void> => ipcRenderer.invoke(CHANNELS.voiceStart),

  answerPermission: (requestId: string, answer: PermissionAnswer): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.permissionAnswer, requestId, answer),
  permissionRules: (): Promise<Array<{ id: string; toolName: string; target?: string }>> =>
    ipcRenderer.invoke(CHANNELS.permissionRules),
  deletePermissionRule: (ruleId: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.permissionRuleDelete, ruleId),
  answerPlan: (id: TabId, requestId: string, decision: PlanDecision): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.planAnswer, id, requestId, decision),

  /** `notes`: question text -> the user's comment on the chosen option. */
  answerQuestion: (
    id: TabId,
    toolUseId: string,
    answers: Record<string, string>,
    notes?: Record<string, string>
  ): Promise<void> => ipcRenderer.invoke(CHANNELS.questionAnswer, id, toolUseId, answers, notes),

  listHistory: (tabId: TabId): Promise<SessionSummary[]> =>
    ipcRenderer.invoke(CHANNELS.historyList, tabId),
  openHistory: (tabId: TabId, sessionId: string, title?: string): Promise<TabState | null> =>
    ipcRenderer.invoke(CHANNELS.historyOpen, tabId, sessionId, title),

  pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CHANNELS.dialogPickFolder),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke(CHANNELS.dialogPickFiles),
  fileIndex: (id: TabId): Promise<string[]> => ipcRenderer.invoke(CHANNELS.filesIndex, id),

  /** Which candidate texts (`src/a.ts:3`) exist, relative to the tab's folder; null where not. */
  resolvePaths: (tabId: TabId, raws: string[]): Promise<Array<ResolvedPath | null>> =>
    ipcRenderer.invoke(CHANNELS.filesResolve, tabId, raws),
  /** Opens with the default program; an executable is shown in Explorer instead. */
  openPath: (tabId: TabId, absPath: string): Promise<'opened' | 'revealed' | null> =>
    ipcRenderer.invoke(CHANNELS.filesOpen, tabId, absPath),
  revealPath: (tabId: TabId, absPath: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.filesReveal, tabId, absPath),
  /** A pasted image made fit to send: bounded, with a thumbnail and a copy on disk. */
  prepareImage: (dataBase64: string, mediaType: string): Promise<PreparedImage | { error: string }> =>
    ipcRenderer.invoke(CHANNELS.filesPrepareImage, dataBase64, mediaType),
  /** null when the editor started; otherwise a message to show (the template needs fixing). */
  openInEditor: (
    tabId: TabId,
    absPath: string,
    line?: number,
    column?: number
  ): Promise<string | null> =>
    ipcRenderer.invoke(CHANNELS.filesOpenInEditor, tabId, absPath, line, column),

  // File.path was removed in Electron 32; webUtils is the supported way to
  // learn where a dropped or pasted file lives on disk.
  pathForFile: (file: File): string | null => {
    try {
      const path = webUtils.getPathForFile(file) || null
      // Stage 6: main uploads to a server only files it knows were chosen (filesUploadRemote).
      if (path) ipcRenderer.send(CHANNELS.filesSeen, path)
      return path
    } catch {
      return null
    }
  },

  minimize: (): Promise<void> => ipcRenderer.invoke(CHANNELS.windowMinimize),
  toggleMaximize: (): Promise<boolean> => ipcRenderer.invoke(CHANNELS.windowMaximize),
  closeWindow: (): Promise<void> => ipcRenderer.invoke(CHANNELS.windowClose),
  zoom: (step: 'in' | 'out' | 'reset'): Promise<void> => ipcRenderer.invoke(CHANNELS.windowZoom, step),
  reloadWindow: (): Promise<void> => ipcRenderer.invoke(CHANNELS.windowReload),
  /** Fire-and-forget: an error the window caught in itself, for the log. */
  reportError: (report: RendererErrorReport): void => ipcRenderer.send(CHANNELS.rendererError, report),

  /** A web link, where the setting «Открывать ссылки» says: Qclod's «Просмотр» or the browser. */
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(CHANNELS.openExternal, url),
  /** 1.1.0: the same link where the person said, whatever the setting. */
  openLink: (url: string, place: 'inside' | 'browser'): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.openLink, url, place),

  checkEnvironment: (): Promise<EnvironmentReport> => ipcRenderer.invoke(CHANNELS.setupCheck),
  installAgent: (): Promise<boolean> => ipcRenderer.invoke(CHANNELS.setupInstall),
  cancelInstall: (): Promise<void> => ipcRenderer.invoke(CHANNELS.setupCancel),
  /** Opens `claude auth login` in its own window and starts watching for success. */
  login: (): Promise<void> => ipcRenderer.invoke(CHANNELS.setupLogin),
  onSetupOutput: (cb: (line: string) => void) => on(CHANNELS.setupOutput, cb),
  onLoginProgress: (cb: (p: LoginProgress) => void) => on(CHANNELS.setupLoginProgress, cb),

  /** Whether a new version of Qclod is downloaded and waits for a restart. */
  getUpdate: (): Promise<UpdateState> => ipcRenderer.invoke(CHANNELS.updateGet),
  /** Quits and installs the downloaded version; false when there is none. */
  restartToUpdate: (): Promise<boolean> => ipcRenderer.invoke(CHANNELS.updateRestart),
  onUpdateChanged: (cb: (s: UpdateState) => void) => on(CHANNELS.updateChanged, cb),

  onRibbon: (cb: (e: RibbonEvent) => void) => on(CHANNELS.ribbonChanged, cb),
  onPanel: (cb: (e: PanelEvent) => void) => on(CHANNELS.panelChanged, cb),
  onStatus: (cb: (e: StatusEvent) => void) => on(CHANNELS.statusChanged, cb),
  onTabsChanged: (cb: (tabs: TabState[]) => void) => on(CHANNELS.tabsChanged, cb),
  onActivateTab: (cb: (id: TabId) => void) => on(CHANNELS.activateTab, cb),
  onSettingsChanged: (cb: (s: AppSettings) => void) => on(CHANNELS.settingsChanged, cb),
  onCommandsChanged: (cb: (e: { tabId: TabId; commands: CommandInfo[] }) => void) =>
    on(CHANNELS.commandsChanged, cb),

  // — этап 2: проекты, раскладка, окно-заглушка. `hostId` is for этап 6 (a
  // folder on another machine); absent, the folder is local.
  getLayout: (): Promise<LayoutState> => ipcRenderer.invoke(CHANNELS.layoutGet),
  setLayout: (patch: LayoutPatch): Promise<LayoutState> => ipcRenderer.invoke(CHANNELS.layoutSet, patch),
  onLayoutChanged: (cb: (l: LayoutState) => void) => on(CHANNELS.layoutChanged, cb),
  /** A project's past conversations. */
  projectHistory: (cwd: string, hostId?: string): Promise<SessionSummary[]> =>
    ipcRenderer.invoke(CHANNELS.projectHistory, cwd, hostId),
  /** Opens a past conversation of a project in a chat of its own; null when it could not. */
  openProjectSession: (
    cwd: string,
    sessionId: string,
    title?: string,
    hostId?: string
  ): Promise<TabState | null> =>
    ipcRenderer.invoke(CHANNELS.projectOpenSession, cwd, sessionId, title, hostId),
  /** «Убрать из списка»: the project leaves the sidebar. */
  forgetProject: (cwd: string, hostId?: string): Promise<LayoutState> =>
    ipcRenderer.invoke(CHANNELS.projectForget, cwd, hostId),
  /** A project's place in the sidebar, by its key: before `beforeKey`, or last (null). */
  moveProject: (key: string, beforeKey: string | null): Promise<LayoutState> =>
    ipcRenderer.invoke(CHANNELS.projectMove, key, beforeKey),
  /** «Переименовать» on a past conversation; false when nothing was written. */
  renameProjectSession: (cwd: string, sessionId: string, title: string, hostId?: string): Promise<boolean> =>
    ipcRenderer.invoke(CHANNELS.projectRenameSession, cwd, sessionId, title, hostId),
  /** The window that would not start: try it again. */
  retryRenderer: (): Promise<void> => ipcRenderer.invoke(CHANNELS.rendererRetry),
  openLogs: (): Promise<void> => ipcRenderer.invoke(CHANNELS.logsOpen),

  // — stage 6
  /** The Mac application menu (Настройки…): the window does what the key would. */
  onAppAction: (cb: (id: 'settings' | 'newTab' | 'vpnSettings') => void) => on(CHANNELS.appAction, cb),

  // — stage 3: autonomy
  /** «Остановить таймер», or the person started answering: no auto-answer for this card. */
  autonomyHold: (tabId: string, cardId: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.autonomyHold, tabId, cardId),
  /** «Ответить сейчас»: what the running timer would do, done at once. */
  autonomyAnswerNow: (tabId: string, cardId: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.autonomyAnswerNow, tabId, cardId),

  // — Stage 5: voice
  voice: {
    models: (): Promise<VoiceModelsSnapshot> => ipcRenderer.invoke(CHANNELS.voiceModels),
    download: (id: VoiceModelId): Promise<void> => ipcRenderer.invoke(CHANNELS.voiceDownload, id),
    cancelDownload: (id: VoiceModelId): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.voiceCancelDownload, id),
    remove: (id: VoiceModelId): Promise<void> => ipcRenderer.invoke(CHANNELS.voiceDelete, id),
    begin: (tabId: TabId): Promise<{ session: string } | { error: VoiceErrorCode }> =>
      ipcRenderer.invoke(CHANNELS.voiceBegin, tabId),
    end: (session: string): Promise<void> => ipcRenderer.invoke(CHANNELS.voiceEnd, session),
    audio: (session: string, pcm: Float32Array): void =>
      ipcRenderer.send(CHANNELS.voiceAudio, session, pcm),
    openMicSettings: (): Promise<void> => ipcRenderer.invoke(CHANNELS.voiceOpenMicSettings),
    /** Microsoft's VC++ Redistributable download, for Whisper (I4). */
    openVcRedist: (): Promise<void> => ipcRenderer.invoke(CHANNELS.voiceOpenVcRedist),
    onEvent: (cb: (e: VoiceEvent) => void) => on(CHANNELS.voiceEvent, cb),
    onModelsChanged: (cb: (s: VoiceModelsSnapshot) => void) => on(CHANNELS.voiceModelsChanged, cb)
  },
  // — этап 4: сабагенты. Из окна — только id карточки ленты и текст.
  /** Пишет сабагенту этой карточки через главного агента. */
  sendToSubagent: (tabId: TabId, cardId: string, text: string): Promise<SubagentSendResult> =>
    ipcRenderer.invoke(CHANNELS.agentSubagentSend, tabId, cardId, text),
  /** Останавливает сабагента этой карточки. */
  stopSubagent: (tabId: TabId, cardId: string): Promise<SubagentStopResult> =>
    ipcRenderer.invoke(CHANNELS.agentSubagentStop, tabId, cardId),

  // — stage 6: servers over SSH. Handlers come with tasks 15–26; main checks
  // every argument (sanitize.ts) before it reaches ssh or the relay.
  listServers: (): Promise<ServerView[]> => ipcRenderer.invoke(CHANNELS.serversList),
  /** A new or changed server; `password` only with auth 'password' and «Запомнить». */
  saveServer: (entry: ServerEntry, password?: string): Promise<ServerView[]> =>
    ipcRenderer.invoke(CHANNELS.serversSave, entry, password),
  removeServer: (hostId: string): Promise<ServerView[]> => ipcRenderer.invoke(CHANNELS.serversRemove, hostId),
  /** Runs the connection checklist; true when the server is online. */
  connectServer: (hostId: string): Promise<boolean> => ipcRenderer.invoke(CHANNELS.serversConnect, hostId),
  forgetServerPassword: (hostId: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.serversForgetPassword, hostId),
  /** The person's answer to a question ssh asked (host key, password…). */
  answerSshPrompt: (answer: SshPromptAnswer): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.serversPromptAnswer, answer),
  listServerDir: (
    hostId: string,
    path: string
  ): Promise<{ path: string; entries: FsEntry[]; truncated: boolean }> =>
    ipcRenderer.invoke(CHANNELS.serversListDir, hostId, path),
  /** «Открыть здесь»: a chat in that folder of the server; null when it could not. */
  openServerFolder: (hostId: string, path: string): Promise<TabState | null> =>
    ipcRenderer.invoke(CHANNELS.serversOpenFolder, hostId, path),
  /** `claude auth login` on the server; progress comes as onServerLoginProgress. */
  serverLogin: (hostId: string): Promise<void> => ipcRenderer.invoke(CHANNELS.serversLogin, hostId),
  serverLoginCode: (hostId: string, code: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.serversLoginCode, hostId, code),
  /** «Обновить посредник»; `force` — even with agents at work (they restart with the same conversation). */
  updateRelay: (hostId: string, force: boolean): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.serversUpdateRelay, hostId, force),
  /** A file for the viewer, here or on the tab's server. */
  readForViewer: (source: FileSource, tabId: TabId, path: string): Promise<ViewerContent> =>
    ipcRenderer.invoke(CHANNELS.viewerRead, source, tabId, path),
  /** A local file for a card: its size and a thumbnail (≤ 512 px) made by main. */
  previewFile: (tabId: TabId, path: string): Promise<FilePreview> =>
    ipcRenderer.invoke(CHANNELS.filesPreview, tabId, path),
  /** A server's file, downloaded and opened with the default program. */
  downloadAndOpen: (tabId: TabId, path: string): Promise<'opened' | 'revealed' | null> =>
    ipcRenderer.invoke(CHANNELS.viewerDownloadOpen, tabId, path),
  /** A local file, uploaded to the tab's server; its path there, or why not. */
  uploadRemoteFile: (tabId: TabId, localPath: string): Promise<{ remotePath: string } | { error: string }> =>
    ipcRenderer.invoke(CHANNELS.filesUploadRemote, tabId, localPath),
  /** A terminal on the tab's server; resolves with its id. */
  terminalOpen: (tabId: TabId, cols: number, rows: number): Promise<string> =>
    ipcRenderer.invoke(CHANNELS.terminalOpen, tabId, cols, rows),
  terminalResize: (termId: string, cols: number, rows: number): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.terminalResize, termId, cols, rows),
  terminalClose: (termId: string): Promise<void> => ipcRenderer.invoke(CHANNELS.terminalClose, termId),
  /** The tab's terminal again, after its drawer was unmounted: what it printed meanwhile; null — it is gone. */
  terminalAttach: (tabId: TabId, termId: string): Promise<string | null> =>
    ipcRenderer.invoke(CHANNELS.terminalAttach, tabId, termId),
  /** Fire-and-forget: keystrokes for the terminal. */
  terminalInput: (termId: string, data: string): void => ipcRenderer.send(CHANNELS.terminalInput, termId, data),
  onServersChanged: (cb: (servers: ServerView[]) => void) => on(CHANNELS.serversChanged, cb),
  onSshPrompt: (cb: (prompt: SshPrompt) => void) => on(CHANNELS.serversPrompt, cb),
  /** An ssh question gone without an answer from here (timeout, ssh exited): drop its dialog. */
  onSshPromptClosed: (cb: (e: { promptId: string }) => void) => on(CHANNELS.serversPromptClosed, cb),
  onConnectProgress: (cb: (e: { hostId: string; steps: ConnectStep[] }) => void) =>
    on(CHANNELS.serversConnectProgress, cb),
  onServerLoginProgress: (
    cb: (e: {
      hostId: string
      url?: string
      state: 'starting' | 'waitingCode' | 'checking' | 'done' | 'failed'
      email?: string
      error?: string
    }) => void
  ) => on(CHANNELS.serversLoginProgress, cb),
  onTerminalData: (cb: (e: { termId: string; data: string }) => void) => on(CHANNELS.terminalData, cb),
  onTerminalExit: (cb: (e: { termId: string; exitCode: number }) => void) => on(CHANNELS.terminalExit, cb),
  // — этап 7: шаблоны, Git, поиск по истории
  templatesList: (): Promise<PromptTemplate[]> => ipcRenderer.invoke(CHANNELS.templatesList),
  /** The saved template; null when main refused the draft. */
  templatesSave: (d: TemplateDraft): Promise<PromptTemplate | null> =>
    ipcRenderer.invoke(CHANNELS.templatesSave, d),
  /** How many were saved. */
  templatesSaveMany: (ds: TemplateDraft[]): Promise<number> => ipcRenderer.invoke(CHANNELS.templatesSaveMany, ds),
  templatesDelete: (id: string): Promise<boolean> => ipcRenderer.invoke(CHANNELS.templatesDelete, id),
  onTemplatesChanged: (cb: (list: PromptTemplate[]) => void) => on(CHANNELS.templatesChanged, cb),
  /** «Собрать мои шаблоны»: exactly what would be sent, nothing sent yet. */
  harvestPreview: (excludedProjects: string[]): Promise<HarvestPreview> =>
    ipcRenderer.invoke(CHANNELS.harvestPreview, excludedProjects),
  harvestRun: (excludedProjects: string[]): Promise<HarvestOutcome> =>
    ipcRenderer.invoke(CHANNELS.harvestRun, excludedProjects),
  harvestCancel: (): Promise<void> => ipcRenderer.invoke(CHANNELS.harvestCancel),
  /** The window names the tab, never a folder: main knows the tab's folder. */
  gitStatus: (tabId: string): Promise<GitStatus> => ipcRenderer.invoke(CHANNELS.gitStatus, tabId),
  gitDiff: (tabId: string, path: string): Promise<GitFileDiff> =>
    ipcRenderer.invoke(CHANNELS.gitDiff, tabId, path),
  gitCommit: (tabId: string, paths: string[], message: string): Promise<CommitResult> =>
    ipcRenderer.invoke(CHANNELS.gitCommit, tabId, paths, message),
  /** Full-text search over past conversations (Ctrl+K «В разговорах»). */
  historySearch: (query: string): Promise<HistoryHit[]> => ipcRenderer.invoke(CHANNELS.historySearch, query),
  // — 1.0.1: vpn. The window never gets the link back: only host and name (VpnView).
  vpn: {
    get: (): Promise<VpnView> => ipcRenderer.invoke(CHANNELS.vpnGet),
    /** '' forgets the stored link. Rejects with a short reason for a bad one. */
    setLink: (link: string): Promise<VpnView> => ipcRenderer.invoke(CHANNELS.vpnSetLink, link),
    /** 1.0.3: the link straight from the clipboard, read in main. */
    pasteLink: (): Promise<VpnView> => ipcRenderer.invoke(CHANNELS.vpnPasteLink),
    setOptions: (o: {
      autoConnect?: boolean
      sites?: string | string[] | 'defaults'
      mode?: VpnMode
      strict?: boolean
      alignLocale?: boolean
      fixedPort?: number | null
    }): Promise<VpnView> =>
      ipcRenderer.invoke(CHANNELS.vpnSetOptions, o),
    connect: (): Promise<VpnView> => ipcRenderer.invoke(CHANNELS.vpnConnect),
    disconnect: (): Promise<VpnView> => ipcRenderer.invoke(CHANNELS.vpnDisconnect),
    /** 1.0.3: «Проверить» — through the tunnel and without it. */
    check: (): Promise<VpnCheck> => ipcRenderer.invoke(CHANNELS.vpnCheck),
    /** 1.0.3: the connection journal (last 200 lines, no secrets). */
    journal: (): Promise<string[]> => ipcRenderer.invoke(CHANNELS.vpnJournal),
    /** Opens tg://socks for the fixed port (main knows it). Resolves with the link. */
    openTelegram: (): Promise<string> => ipcRenderer.invoke(CHANNELS.vpnTelegram),
    onChanged: (cb: (v: VpnView) => void) => on(CHANNELS.vpnChanged, cb)
  },
  // — учётки: профили Claude Code. Calls that change the list answer with the new one.
  accounts: {
    get: (): Promise<AccountsView> => ipcRenderer.invoke(CHANNELS.accountsGet),
    /** Asks every account's `claude auth status` again. */
    refresh: (): Promise<AccountsView> => ipcRenderer.invoke(CHANNELS.accountsRefresh),
    /** `starter`: a copy of the main profile's settings.json, CLAUDE.md and MCP servers. */
    add: (name: string, starter: boolean): Promise<AccountsView> => ipcRenderer.invoke(CHANNELS.accountsAdd, name, starter),
    rename: (id: string, name: string): Promise<AccountsView> => ipcRenderer.invoke(CHANNELS.accountsRename, id, name),
    /** Its chats go back to «Основная», then the profile's folder is deleted. */
    remove: (id: string): Promise<AccountsView> => ipcRenderer.invoke(CHANNELS.accountsRemove, id),
    move: (id: string, by: -1 | 1): Promise<AccountsView> => ipcRenderer.invoke(CHANNELS.accountsMove, id, by),
    setOptions: (o: { defaultId?: string; switchOnLimit?: boolean }): Promise<AccountsView> =>
      ipcRenderer.invoke(CHANNELS.accountsSetOptions, o),
    /** `claude auth login` under the profile; progress comes as onLoginProgress. */
    login: (id: string): Promise<void> => ipcRenderer.invoke(CHANNELS.accountsLogin, id),
    loginCode: (id: string, code: string): Promise<void> => ipcRenderer.invoke(CHANNELS.accountsLoginCode, id, code),
    loginCancel: (id: string): Promise<void> => ipcRenderer.invoke(CHANNELS.accountsLoginCancel, id),
    logout: (id: string, confirmed?: boolean): Promise<AccountsView> =>
      ipcRenderer.invoke(CHANNELS.accountsLogout, id, confirmed === true),
    /** The chat goes on under that account; false — it did not move. */
    setTab: (tabId: TabId, id: string): Promise<'resumed' | 'fresh' | false> =>
      ipcRenderer.invoke(CHANNELS.accountsSetTab, tabId, id),
    /** A new chat in that folder under the account. */
    newChat: (cwd: string, id: string): Promise<TabState | null> => ipcRenderer.invoke(CHANNELS.accountsNewChat, cwd, id),
    onChanged: (cb: (v: AccountsView) => void) => on(CHANNELS.accountsChanged, cb),
    onLoginProgress: (cb: (p: AccountLoginProgress) => void) => on(CHANNELS.accountsLoginProgress, cb)
  }
}


export type QclodApi = typeof api

contextBridge.exposeInMainWorld('qclod', api)
