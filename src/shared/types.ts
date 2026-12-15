import type { VoiceSettings } from './voice'

import type { HostInfo, ServerAuth } from './relayProtocol'

import type { DiffHunk } from './toolView'
import type { LinkOpenMode } from './webLinks'

export type TabId = string

/** What a tab's agent is doing right now. */
export type SessionStatus = 'stopped' | 'starting' | 'busy' | 'waiting' | 'idle' | 'error'

export const PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'plan',
  'autoAllow',
  'auto',
  'dontAsk',
  'bypassPermissions'
] as const

export type PermissionMode =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  /**
   * Qclod's own mode, unknown to the SDK: the agent runs in `default` and
   * asks as usual, and Qclod answers every permission request with «allow»
   * by itself. Deny rules still win; questions and plans still go to the user.
   */
  | 'autoAllow'
  | 'auto'
  | 'dontAsk'
  | 'bypassPermissions'

/** The mode the SDK is told: Qclod's own modes run on top of one of its. */
export function sdkPermissionMode(mode: string): string {
  return mode === 'autoAllow' ? 'default' : mode
}

/** What the user attached to a message. */
export type Attachment =
  | {
      kind: 'image'
      mediaType: string
      /** Empty when `path` stands for it: main reads the bytes from the pasted file. */
      dataBase64: string
      /** The copy kept in userData/pastes; a click on the thumbnail opens it. */
      path?: string
      /** A small `data:image/…` picture for the chip and the bubble. */
      thumbnail?: string
      width?: number
      height?: number
    }
  | { kind: 'file'; path: string }

/**
 * A pasted image after main has read, bounded and saved it. The bytes stay in
 * main: `path` stands for them and they are read from it when the message goes.
 */
export interface PreparedImage {
  mediaType: string
  /** A small `data:image/…` picture; empty when there is none (a large GIF or WebP). */
  thumbnail: string
  /** In userData/pastes. */
  path: string
  /** 0 when unknown (GIF and WebP go as they are, unread). */
  width: number
  height: number
}

export interface UserInput {
  text: string
  attachments: Attachment[]
}

// ---------------------------------------------------------------- the ribbon

export interface RibbonBase {
  id: string
  /** Set when this item belongs inside a subagent's nested stream. */
  parentId?: string
}

export type ToolState = 'running' | 'done'

/**
 * What a tool card remembers of the call, beyond its one-line summary. All of
 * it is optional: a snapshot or a stored ribbon from before it existed still
 * reads. Input and output are bounded copies (shared/clip.ts).
 */
export interface ToolCallData {
  /** The call's input, as the agent sent it. */
  input?: Record<string, unknown>
  /** The tool's structured output (the SDK's tool_use_result). */
  output?: unknown
  /** When the call was placed, ms since the epoch. */
  startedAt?: number
  /** How long it ran, measured from the card to its result. */
  durationMs?: number
  /** Pictures the result carried (image blocks), as data URLs: what the agent showed. */
  images?: Array<{ mediaType: string; dataUrl: string }>
}

/** What main says of a file a card shows: its size, and a small picture when it is one. */
export type FilePreview =
  | { kind: 'ok'; size: number; thumb?: { dataUrl: string; width: number; height: number } }
  | { kind: 'error'; message: string }

/** A subagent can also fail, be stopped, or be left running when the session ended. */
export type SubagentState = 'running' | 'done' | 'failed' | 'stopped' | 'unfinished'

/** One question of an AskUserQuestion card. */
export interface QuestionView {
  question: string
  header: string
  options: Array<{ label: string; description: string }>
  multiSelect: boolean
}

/**
 * One element of the conversation as the user reads it. Deliberately a view
 * model, not a copy of the SDK's message: the translator (shared/ribbon.ts)
 * folds a tool call and its result into one item, and a stream of text deltas
 * into one paragraph.
 */
export type RibbonItem =
  | (RibbonBase & {
      kind: 'user'
      text: string
      attachments: Attachment[]
      remote?: true
      /** When it was sent, ms since the epoch; absent in a record that has no time. */
      at?: number
      /** Sent by Qclod itself («продолжай» after a crash, a limit or a restore), not by the person. */
      auto?: true
      /** этап 4: the person wrote this to a subagent; the main agent passes it on. */
      relay?: { cardId: string; agent: string }
    })
  /** The agent finished a turn: when, and how long the turn took. */
  | (RibbonBase & {
      kind: 'turnEnd'
      at: number
      durationMs?: number
      failed?: true
      /** Why it stopped early, when the SDK's result says (a limit of turns, of spend). */
      reason?: string
    })
  | (RibbonBase & { kind: 'agentText'; text: string; streaming: boolean })
  | (RibbonBase & { kind: 'thinking'; text: string; done: boolean; durationMs: number })
  | (RibbonBase & ToolCallData & {
      kind: 'tool'
      toolUseId: string
      name: string
      target: string
      summary: string
      detail: string
      state: ToolState
    })
  | (RibbonBase & ToolCallData & {
      kind: 'toolError'
      toolUseId: string
      name: string
      target: string
      error: string
    })
  | (RibbonBase & {
      kind: 'subagent'
      toolUseId: string
      /** The agent kind, e.g. Explore — what it is. */
      name: string
      /** The task it was given — what it is doing. */
      task: string
      state: SubagentState
      summary: string
      /**
       * What it wrote back when it finished, whole and with its line breaks
       * (at most 8000 characters): AgentOutput's text, or a background
       * agent's notice summary.
       */
      report?: string
      /** Launched with run_in_background: the call returns at once, the agent keeps going. */
      background?: boolean
      agentId?: string
      taskId?: string
      /** The tool it used last, while it works. */
      lastTool?: string
      /** Set when it finishes, from the tool's own run totals. */
      tokens?: number
      durationMs?: number
      toolCalls?: number
      // — этап 4
      /** AgentInput.prompt, at most 8000 characters. */
      prompt?: string
      /** AgentInput.name — the address for SendMessage while the agent works. */
      label?: string
      /** AgentOutput.resolvedModel (or async_launched.resolvedModel). */
      model?: string
      /** ms since the epoch; in history — from the transcript line's timestamp. */
      startedAt?: number
      endedAt?: number
      /** 2 and more once SendMessage has resumed it. */
      runs?: number
    })
  /** этап 4: one message of the conversation with a subagent, in its ribbon. */
  | (RibbonBase & {
      kind: 'agentMessage'
      /** person — набрал человек в ленте сабагента; main — главный агент сам вызвал SendMessage. */
      from: 'person' | 'main'
      text: string
      at?: number
      /** Only with from: 'person'. */
      relayId?: string
      /** Only with from: 'person'. */
      state?: RelayState
    })
  | (RibbonBase & {
      kind: 'permission'
      requestId: string
      toolName: string
      target: string
      state: 'pending' | 'allowed' | 'denied' | 'elsewhere'
      /** How it was allowed; absent means `once` (and in a record from before it existed). */
      scope?: 'once' | 'always' | 'session'
      /** What the user said with a deny. */
      reason?: string
      /** Answered by «авто-да», not by the user. */
      auto?: true
    })
  | (RibbonBase & {
      kind: 'plan'
      requestId: string
      text: string
      state: 'pending' | 'approved' | 'rejected' | 'elsewhere'
      /** What the user said with the decision. */
      comment?: string
      /**
       * The user edited the plan; `text` is the edited plan. With `approved` it
       * runs as edited; with `rejected` it was sent back for the agent to
       * propose again (a CLI older than 2.1.317, ruling S2-R8).
       */
      edited?: true
      /**
       * With `rejected`: the user approved it with an edit or a comment, and a
       * CLI older than 2.1.317 had it sent back for rework instead (S2-R8) —
       * not a refusal, though the agent reads one.
       */
      sentBack?: true
      auto?: true
    })
  | (RibbonBase & {
      kind: 'question'
      toolUseId: string
      questions: QuestionView[]
      /** Question text -> chosen label(s); null while the card is open. */
      answers: Record<string, string> | null
      /** Answered on another device (Remote Control): closed, with no answers of ours. */
      elsewhere?: true
      /** Question text -> the user's comment on the chosen option. */
      notes?: Record<string, string>
      auto?: true
    })
  | (RibbonBase & {
      kind: 'compaction'
      trigger: 'auto' | 'manual'
      freedTokens: number
      /** What the conversation before it was boiled down to, when the transcript has it. */
      summary?: string
    })
  /** Something Qclod itself needs to say: a crash, a session that would not resume. */
  | (RibbonBase & {
      kind: 'notice'
      text: string
      tone: 'info' | 'error'
      /**
       * A way out the notice offers: «Войти» opens the login terminal;
       * «Открыть терминал» opens Claude Code itself in the tab's folder, for
       * commands that exist only there (/chrome, /config…).
       */
      action?: NoticeAction
    })

export type NoticeAction = 'login' | 'terminal'

// ---------------------------------------------------- этап 4: сабагенты

export type SubagentItem = Extract<RibbonItem, { kind: 'subagent' }>

/**
 * What became of a message the person wrote to a subagent: sent — waiting for
 * the main agent; read — the main agent took it; passed — it called
 * SendMessage to that agent; cancelled — it never went.
 */
export type RelayState = 'sent' | 'read' | 'passed' | 'cancelled'

export type SubagentSendResult =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'unknown-agent' | 'not-started' | 'no-send-message' | 'not-running' }

export type SubagentStopResult = 'stopping' | 'not-running' | 'not-started' | 'unsupported' | 'failed'

/** USD per token, worked out from the session's own result.modelUsage. */
export interface CostRates {
  byModel: Record<string, number>
  average: number
}

export interface TodoItem {
  content: string
  status: string
  /** The task in the present tense, shown while it is in progress. */
  activeForm?: string
}

export type RibbonChange =
  | { kind: 'append'; item: RibbonItem }
  | { kind: 'update'; id: string; patch: Partial<RibbonItem> }
  | { kind: 'todo'; items: TodoItem[] }

// ----------------------------------------------------------------- the panel

export interface ContextInfo {
  used: number
  max: number
  percent: number
  /** `kind` is absent in an estimate from the record: all of it is content. */
  categories: Array<{ name: string; tokens: number; kind?: 'used' | 'free' | 'buffer' }>
  /**
   * Worked out from the conversation's record, not reported by a process —
   * a tab not yet started. The process's own answer replaces it.
   */
  estimated?: boolean
}

export interface CostInfo {
  session: number
  /**
   * The conversation was resumed: the CLI counts from when this process
   * opened it, not from the conversation's first message.
   */
  sinceOpen?: boolean
}

/** One subscription window, as `rate_limit_event` reports it (probe note 2). */
export interface LimitWindow {
  /** 0..1 */
  utilization: number
  /** unix seconds */
  resetsAt: number
}

export interface McpServerInfo {
  name: string
  status: 'connected' | 'connecting' | 'failed' | 'needs-auth' | 'pending' | 'disabled'
}

export interface ProjectSettingsInfo {
  hooks: number
  mcpServers: string[]
}

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

/** A model the session offers, as `supportedModels()` reports it. */
export interface ModelOption {
  value: string
  displayName: string
  description: string
  supportedEffortLevels?: EffortLevel[]
}

export interface PanelData {
  context: ContextInfo | null
  cost: CostInfo | null
  limits: { fiveHour: LimitWindow | null; sevenDay: LimitWindow | null }
  model: string | null
  /** What the user may switch to, asked for once per session. */
  models: ModelOption[]
  effort: EffortLevel | null
  permissionMode: PermissionMode
  mcp: McpServerInfo[]
  projectSettings: ProjectSettingsInfo | null
  /** Messages sent while the agent was working, waiting for it to be free. */
  queue: QueuedMessage[]
  /** Background shells and the like, newest first; subagents have their own cards. */
  backgroundTasks: BackgroundTask[]
  /** What Qclod is about to do by itself: answer timers, a limit wait, giving up (stage 3). */
  autonomy: AutonomyView
  /** этап 4: what a token costs, for a subagent's estimate; null until the first result. */
  costRates: CostRates | null
  /** «Связь с Chrome» of a local chat (phone-chrome); absent for a server chat. */
  chrome?: ChromeInfo
}

/** Claude in Chrome as the session started it and as the CLI reports it. */
export interface ChromeInfo {
  /**
   * on: started with --chrome; off: the setting is off (or the person's own
   * --no-chrome); unsupported: this Claude Code does not know the flag.
   */
  launch: 'on' | 'off' | 'unsupported'
  /** The CLI's /chrome state, when it answers: the extension found on this machine. */
  installed?: boolean
  /** The session's Claude in Chrome server is up. */
  connected?: boolean
  /** Why the CLI would not wire it up: the organization forbids it, or no claude.ai subscription. */
  blocked?: 'policy' | 'subscription'
}

// ----------------------------------------------------- stage 3: autonomy

/** One running auto-answer countdown, for PinnedCard's `autoAnswer` prop. */
export interface AutoAnswerTimer {
  /** The question's toolUseId or the plan's requestId — the card's own id. */
  cardId: string
  kind: 'question' | 'plan'
  /** epoch ms */
  deadline: number
  /** What Qclod will do: «Qclod выберет «Да»», «Qclod одобрит план». */
  label: string
}

export interface AutonomyView {
  timers: AutoAnswerTimer[]
  /** Waiting out a usage limit; continueAt — when «продолжай» goes. */
  limitWait: { resetsAt: number | null; continueAt: number; weekly: boolean } | null
  /** Qclod stopped carrying on by itself; cleared by the person's next message. */
  gaveUp: 'crashes' | 'limits' | null
}

export const NO_AUTONOMY: AutonomyView = { timers: [], limitWait: null, gaveUp: null }

/** What tabs.json keeps for autonomy; absent fields mean «нет». */
export interface TabAutonomyRecord {
  working?: true
  remote?: true
  limitUntil?: number
}

/**
 * waiting — агент ещё запускается, сообщение у Qclod; sending — ушло в CLI, ответа нет;
 * queued — CLI поставил в очередь; cancelling — просили отменить, ждём ответа.
 */
export type QueuedState = 'waiting' | 'sending' | 'queued' | 'cancelling'

/** A message waiting its turn: what the strip above the input field shows of it. */
export interface QueuedMessage {
  id: string
  text: string
  /** How many files and pictures go with it. */
  attachments: number
  state: QueuedState
  canSendNow: boolean
  /** этап 4: a message to a subagent, passed on by the main agent — the strip offers no «Изменить». */
  relay?: true
}

/**
 * One background task as the status line lists it, from the SDK's task_*
 * events. The end time is ours: the SDK's notification carries none.
 */
export interface BackgroundTask {
  taskId: string
  toolUseId?: string
  /** этап 4: a shell command or a subagent. */
  kind: 'command' | 'agent'
  subagentType?: string
  /** task_progress.summary */
  summary?: string
  /** task_type as the SDK names it: local_bash, monitor, … */
  type: string
  description: string
  /** The Bash call's command, when the task came from one. */
  command?: string
  /** interrupted: the agent itself died while the task ran; no end was ever reported. */
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted'
  /** epoch ms */
  startedAt: number
  endedAt?: number
}

/** The end of a background task's output (get_task_output: the last 8 KiB). */
export interface TaskOutput {
  output: string
  totalBytes: number
  truncated: boolean
}

// ------------------------------------------------------------------ the rest

export interface LaunchOverrides {
  model?: string
  permissionMode?: PermissionMode
  extraFlags?: string
  /** Kept in Qclod's tabs.json; applied per session, never to the user's settings. */
  effort?: EffortLevel
}

export interface PersistedTab {
  id: TabId
  cwd: string
  title: string
  /** The title is the person's own («Переименовать»): no automatic title replaces it. Kept in tabs.json. */
  titleCustom?: true
  overrides: LaunchOverrides
  /** Lets the tab pick its conversation back up after a restart (spec 6.9). */
  lastSessionId?: string
  /** Whether it was working, Remote Control wanted, a limit waited out (stage 3). */
  autonomy?: TabAutonomyRecord
  /** stage 6: the chat runs on a server, through its relay. Kept in tabs.json. */
  server?: TabServer
  /** Учётки: the Claude Code profile of a local chat; absent — «Основная». Kept in tabs.json. */
  accountId?: string
}

export interface TabState extends PersistedTab {
  status: SessionStatus
  badge: boolean
  error?: string
  missingCwd?: boolean
  /**
   * The session never got to the conversation — no agent found, not logged
   * in — and the tab still knows which one it was: «Повторить» opens that
   * same conversation, where «Начать заново» would drop it.
   */
  canRetry?: boolean
  /** Remote Control of this tab; live-only, never written to tabs.json. */
  remote?: RemoteInfo
}

export type RemoteState = 'off' | 'connecting' | 'on' | 'reconnecting' | 'failed'
export type RemoteBlock = 'sdk' | 'cli' | 'api_key' | 'provider' | 'login'
export interface RemoteInfo {
  state: RemoteState
  url?: string
  problem?: string
  blocked?: RemoteBlock
}

export interface CommandInfo {
  name: string
  description: string
  argumentHint: string
  aliases?: string[]
  builtin?: boolean
  /** Set when the command cannot work here, e.g. /remote-control when Remote Control is blocked. */
  unavailableReason?: string
}

export interface SessionSummary {
  id: string
  title: string
  firstMessage: string
  updatedAt: number
}

export interface PermissionRequest {
  requestId: string
  tabId: TabId
  toolName: string
  target: string
  input: Record<string, unknown>
  /**
   * The tab is in «авто-да»: a saved rule still decides, otherwise the answer
   * is «allow» without asking anyone.
   */
  auto?: boolean
}

export interface PermissionAnswer {
  behavior: 'allow' | 'deny'
  remember?: boolean
  /** «Разрешить до конца сессии»: until this tab's process ends; never written to disk. */
  forSession?: true
  /** Why the user denied it, for the agent to read. */
  message?: string
  /**
   * The tool's input as it should run — how a question's answers reach the
   * agent. Set only inside the main process: the window's answer never
   * carries it (sanitizeAnswer drops it), so the window cannot rewrite what a
   * tool does.
   */
  updatedInput?: Record<string, unknown>
}

/** What the user decided about a plan; the window never sends the tool's input itself. */
export interface PlanDecision {
  approve: boolean
  comment?: string
  /** The plan as the user edited it; absent when it was not edited. */
  plan?: string
}

// ------------------------------------------------------- projects and layout

/** A folder in the sidebar. */
export interface ProjectEntry {
  cwd: string
  collapsed: boolean
  /** этап 6 */
  hostId?: string
}

/** The window's layout, kept by main (userData/layout.json): window state, not a setting. */
export interface LayoutState {
  /** Left to right, at most 4. */
  panes: TabId[]
  active: TabId | null
  /** Fractions, one per pane, summing to 1. */
  paneWidths: number[]
  sidebarCollapsed: boolean
  /** In the order they first appeared. */
  projects: ProjectEntry[]
}

export type LayoutPatch = Partial<Pick<LayoutState, 'panes' | 'paneWidths' | 'sidebarCollapsed'>> & {
  /** `hostId` (stage 6): a project on that server. */
  projectCollapsed?: { cwd: string; collapsed: boolean; hostId?: string }
}

/** Frozen through and through: copy it, never change it in place. */
export const DEFAULT_LAYOUT: LayoutState = Object.freeze({
  panes: Object.freeze([]) as unknown as TabId[],
  active: null,
  paneWidths: Object.freeze([]) as unknown as number[],
  sidebarCollapsed: false,
  projects: Object.freeze([]) as unknown as ProjectEntry[]
})

export interface AppSettings {
  agentPath: string
  globalHotkey: string
  notificationsEnabled: boolean
  soundEnabled: boolean
  closeToTray: boolean
  panelOpen: boolean
  /**
   * How to open a file in the user's editor: `code -g {path}:{line}`. Empty
   * means no editor, and the path menu has no such item.
   */
  editorCommand: string
  /** «Авто-да»: minutes before Qclod answers a question or a plan by itself, 1…60. */
  autoAnswerMinutes: number
  /** Start Qclod when Windows starts (an installed build only). */
  openAtLogin: boolean
  /**
   * «Связь с Chrome»: a local chat's Claude Code starts with --chrome (Claude
   * in Chrome) when the CLI knows the flag. Under the SDK the CLI ignores its
   * own «Enabled by default» — the host has to ask (phone-chrome).
   */
  chrome: boolean
  /** The sidebar lists each project's past conversations under its chats. Off: they are found by the search only. */
  sidebarPast: boolean
  /** A chat's row also says its account, Remote Control and server. Off: the status and the title alone. */
  sidebarDetails: boolean
  /** 1.1.0: «Открывать ссылки» — which web links open in Qclod's «Просмотр» (through the VPN), which in the browser. */
  openLinks: LinkOpenMode
  /** Stage 5: voice input — the chosen model and the replacement dictionary. */
  voice: VoiceSettings
  defaults: LaunchOverrides
}

export interface ToolReport {
  found: boolean
  version?: string
  path?: string
  /** Why the agent was not found, when there is something specific to say. */
  problem?: string
}

/** What `claude auth status` says; 'unknown' when it could not be asked or read. */
export type AuthStatus = 'in' | 'out' | 'unknown'

/** The login watch, as the setup screen hears it. */
export type LoginProgress = 'waiting' | 'in' | 'timeout'

/** The app's own update: nothing to say yet, or a new version downloaded and waiting for a restart. */
/**
 * `ready`: downloaded, installs on restart (Windows). `available`: a newer release exists and the
 * person downloads it by hand (Mac, no auto-update); `url` is its release page.
 */
export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'ready'; version: string }
  | { kind: 'available'; version: string; url: string }

/** What the machine has, for the setup screen. */
export interface EnvironmentReport {
  agent: ToolReport
  /** How this machine can install the agent, if it has to. */
  installMethod: 'winget' | 'npm' | null
  /** null when there is no agent to ask. */
  auth: AuthStatus | null
  /** The agent is there and not known to be logged out. */
  ready: boolean
}

export interface HotkeyRegistration {
  ok: boolean
  accelerator: string
  reason?: string
}

export interface RibbonEvent {
  tabId: TabId
  changes: RibbonChange[]
  /**
   * The revision of the last change in `changes`. Grows with every change,
   * across sessions; orders events against snapshots.
   */
  rev: number
}

/** A tab's whole ribbon at revision `rev` — what a window asks for to catch up. */
export interface RibbonSnapshot {
  rev: number
  items: RibbonItem[]
  todo: TodoItem[] | null
}

export interface PanelEvent {
  tabId: TabId
  patch: Partial<PanelData>
  /** Grows with every patch, across sessions; orders events against snapshots. */
  rev: number
}

/** A tab's whole panel at revision `rev` — what a window asks for to catch up. */
export interface PanelSnapshot {
  rev: number
  data: PanelData
}

export interface StatusEvent {
  tabId: TabId
  status: SessionStatus
  error?: string
  /** The agent was working and has stopped — the only state worth a chime. */
  finished?: boolean
  /**
   * What a notification quotes and whether it is due: the first line of the
   * answer or of the open card, and `auto` when Qclod's own «продолжай» began
   * the turn. `key` is the turn or card, so one gets one notification.
   */
  attention?: { key: string; line: string; auto?: true }
}

/**
 * A path from the agent's text that main found on disk. `raw` is the text as
 * it stands (line suffix included), so the window can match it back.
 */
export interface ResolvedPath {
  raw: string
  absPath: string
  isDir: boolean
  line?: number
  column?: number
}

// stage 6: servers over SSH

export type ServerColour = 'blue' | 'violet' | 'green' | 'amber' | 'rose' | 'cyan'

export interface ServerEntry {
  id: string
  label: string
  /** user@host or a Host of ~/.ssh/config. */
  target: string
  port?: number
  identityFile?: string
  auth: 'key' | 'password'
  colour: ServerColour
  /** Folders opened there, newest first. */
  recent: string[]
  /** Came from ~/.ssh/config rather than the form. */
  fromConfig: boolean
}

export type ServerConnState =
  | 'idle'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'offline'
  | 'needsAuth'
  | 'hostKeyChanged'
  | 'error'

export interface ServerView extends ServerEntry {
  state: ServerConnState
  problem?: string
  hasPassword: boolean
  info?: HostInfo & { claudeVersion: string | null }
  account?: ServerAuth
  relayUpdate?: 'pending' | 'required'
  /** Stage 6 (task 20): whether a password can be kept (safeStorage works on this machine). */
  canStorePassword?: boolean
}

/** Which server a tab's chat runs on; relaySessionId once the relay has opened it. */
export interface TabServer {
  hostId: string
  relaySessionId?: string
}

/** A question ssh asks through askpass, for the window to put to the person. */
export type SshPrompt =
  | { promptId: string; hostId: string; kind: 'hostKey'; host: string; keyType: string; fingerprint: string }
  | {
      promptId: string
      hostId: string
      kind: 'password' | 'passphrase' | 'other'
      text: string
      canRemember: boolean
      retry: boolean
    }

export type SshPromptAnswer =
  | { promptId: string; ok: false }
  | { promptId: string; ok: true; value: string; remember?: boolean }

/** One line of the connection checklist. */
export interface ConnectStep {
  id: 'ssh' | 'auth' | 'claude' | 'relay' | 'login'
  state: 'pending' | 'running' | 'ok' | 'warn' | 'fail'
  text: string
  hint?: string
}

export type FileSource = { kind: 'local' } | { kind: 'remote'; hostId: string }

export type ViewerContent =
  | { kind: 'text'; text: string; language: string; size: number; truncated: boolean }
  | { kind: 'image'; dataUrl: string; size: number }
  | { kind: 'binary'; size: number }
  | { kind: 'error'; message: string }

/** An error the window caught in itself, sent to the main process for the log. */
export interface RendererErrorReport {
  scope: 'app' | 'pane' | 'window'
  message: string
  stack?: string
  componentStack?: string
}

// ------------------------------------------- этап 7: шаблоны, Git, поиск по истории

/** Limits of the owner's prompt templates (userData/templates.json). */
export const TEMPLATE_LIMITS = {
  maxCount: 500,
  title: 80,
  body: 20_000,
  saveMany: 50,
  /** How many projects one starter can be tied to, and how long a project key may be. */
  projects: 50,
  projectKey: 1100
} as const

/** A prompt template: inserted at the caret; `{{что подставить}}` marks a place to fill. */
export interface PromptTemplate {
  id: string
  title: string
  body: string
  origin: 'manual' | 'harvest'
  createdAt: number
  updatedAt: number
  /** 1.1.0: a starter — a button on the empty chat that sends the text as the first message. */
  starter?: true
  /** A starter's projects, as projectKey(cwd, hostId); absent — every project. */
  projects?: string[]
  /** A starter's place among the buttons, lowest first; main numbers a new one last. */
  order?: number
}

/**
 * What the window sends to save: no id — a new template. On an update a
 * starter field left out stays as it was; `starter: false` takes the button
 * (with its projects and place) away, `projects: []` means every project.
 */
export interface TemplateDraft {
  id?: string
  title: string
  body: string
  origin?: 'manual' | 'harvest'
  starter?: boolean
  projects?: string[]
  order?: number
}

/** One project in «Собрать мои шаблоны»: how much of it would be read. */
export interface HarvestProject {
  key: string
  label: string
  sessions: number
  prompts: number
  chars: number
}

/** Exactly what would go to Claude: the person's messages only, within the limits. */
export interface HarvestPreview {
  projects: HarvestProject[]
  items: { projectKey: string; text: string }[]
  prompts: number
  sessions: number
  chars: number
  sinceDays: number
  truncated: boolean
  model: string
}

/** A template Claude proposes; `duplicate` — one like it is already saved. */
export interface TemplateProposal {
  title: string
  body: string
  why: string
  duplicate: boolean
}

export type HarvestErrorReason = 'noAgent' | 'notLoggedIn' | 'limit' | 'timeout' | 'cancelled' | 'badAnswer' | 'failed'

export type HarvestOutcome =
  | { kind: 'ok'; proposals: TemplateProposal[]; costUsd: number | null }
  | { kind: 'empty' }
  | { kind: 'error'; reason: HarvestErrorReason; detail?: string }

export type GitChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict' | 'typechange'

export interface GitChange {
  path: string
  oldPath?: string
  kind: GitChangeKind
}

export type GitStatus =
  | { kind: 'ok'; branch: string | null; detachedAt: string | null; initial: boolean; changes: GitChange[]; truncated: boolean }
  | { kind: 'notRepo' }
  | { kind: 'noGit' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'error'; message: string }

export type GitFileDiff =
  | { kind: 'text'; hunks: DiffHunk[]; added: number; removed: number; truncatedLines: number }
  | { kind: 'binary' }
  | { kind: 'tooLarge'; bytes: number }
  | { kind: 'error'; message: string }

export type CommitResult =
  | { ok: true; hash: string; summary: string }
  | { ok: false; reason: 'identity' | 'nothing' | 'locked' | 'conflict' | 'stale' | 'busy' | 'failed'; message: string }

/** One match of the full-text search over past conversations. */
export interface HistoryHit {
  sessionId: string
  cwd: string
  projectLabel: string
  title: string
  snippet: string
  matchStart: number
  matchLength: number
  role: 'user' | 'assistant'
  updatedAt: number
}
