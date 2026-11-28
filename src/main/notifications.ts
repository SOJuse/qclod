import type { AppSettings, RibbonItem, SessionStatus, StatusEvent } from '../shared/types'

export interface NotificationInput {
  status: SessionStatus
  tabTitle: string
  isWindowFocused: boolean
  settings: AppSettings
  /** First line of the answer / the question the notification quotes. */
  line?: string
  /** The turn was started by Qclod itself («продолжай»): nobody is waiting for it. */
  auto?: boolean
}

export interface NotificationPlan {
  title: string
  body: string
  silent: boolean
}

/** The first non-empty line, markdown marks trimmed, cut to a notification's size. */
export function firstLine(text: string | undefined): string {
  const line = (text ?? '')
    .split(String.fromCharCode(10))
    .map((l) => l.trim().replace(/^[ #>*`-]+/, "").trim())
    .find((l) => l.length > 0)
  if (!line) return ''
  return line.length > 140 ? `${line.slice(0, 139)}…` : line
}

/** States worth interrupting someone for. */
function worthTelling(status: SessionStatus): boolean {
  return status === 'idle' || status === 'waiting' || status === 'error'
}

/**
 * Decides whether a status change deserves the user's attention, and what to
 * say. Nothing is announced while they are looking at the window.
 */
export function notificationFor(input: NotificationInput): NotificationPlan | null {
  if (input.isWindowFocused) return null
  if (!input.settings.notificationsEnabled) return null
  if (!worthTelling(input.status)) return null
  if (input.auto && input.status === 'idle') return null

  const line = firstLine(input.line)
  const body =
    input.status === 'waiting'
      ? line || 'Агент ждёт вашего ответа'
      : input.status === 'error'
        ? 'Сессия прервалась'
        : line || 'Агент закончил работу'
  const verdict =
    input.status === 'waiting' ? 'ждёт ответа' : input.status === 'error' ? 'прервано' : 'готово'

  return {
    title: `${input.tabTitle} — ${verdict}`,
    body,
    silent: !input.settings.soundEnabled
  }
}

/**
 * Shows the notification, if the state deserves one. Clicking it brings the
 * tab that caused it to the front — a notification you cannot act on is noise.
 */
export function notifyIfNeeded(input: {
  settings: AppSettings
  tab: { title: string }
  status: SessionStatus
  isActive: boolean
  line?: string
  auto?: boolean
  /** A stand-in for Electron's Notification (tests). */
  notifier?: typeof import('electron').Notification
  onActivate: () => void
}): void {
  const plan = notificationFor({
    status: input.status,
    tabTitle: input.tab.title,
    isWindowFocused: input.isActive,
    settings: input.settings,
    ...(input.line !== undefined ? { line: input.line } : {}),
    ...(input.auto ? { auto: true } : {})
  })
  if (!plan) return

  const Notification = input.notifier ?? (require('electron') as typeof import('electron')).Notification
  if (!Notification.isSupported()) return

  const notification = new Notification(plan)
  notification.on('click', input.onActivate)
  notification.show()
}

/** What Qclod itself has to say about a tab (autonomy gave up on something), or nothing when notifications are off. */
export function alertPlan(settings: AppSettings, title: string, body: string): NotificationPlan | null {
  if (!settings.notificationsEnabled) return null
  return { title, body, silent: !settings.soundEnabled }
}

/**
 * A notification that does not depend on the window being unfocused: the
 * autonomy host gave up on something and the person should know. Clicking it
 * brings the tab to the front.
 */
export function alertNotification(input: {
  settings: AppSettings
  title: string
  body: string
  onActivate: () => void
}): void {
  const plan = alertPlan(input.settings, input.title, input.body)
  if (!plan) return
  const { Notification } = require('electron') as typeof import('electron')
  if (!Notification.isSupported()) return
  const notification = new Notification(plan)
  notification.on('click', input.onActivate)
  notification.show()
}

/**
 * A permission request raises the window only when it is for the tab being
 * looked at. For a background tab the status badge and the notification say
 * so, and the window stays where the user left it.
 */
export function shouldRaiseWindowForPermission(
  activeTabId: string | null,
  requestTabId: string
): boolean {
  return activeTabId !== null && activeTabId === requestTabId
}

/**
 * What the notification for this status should quote, read from the ribbon:
 * the open card (waiting) or the turn's last answer (finished). `key` makes
 * it one notification per card or turn.
 */
export function attentionFrom(items: RibbonItem[], status: SessionStatus): StatusEvent['attention'] | undefined {
  const top = items.filter((i) => !i.parentId)
  if (status === 'waiting') {
    for (let n = top.length - 1; n >= 0; n--) {
      const i = top[n]!
      if (i.kind === 'permission' && i.state === 'pending') {
        return { key: `card:${i.requestId}`, line: `${i.toolName} ${i.target}`.trim() }
      }
      if (i.kind === 'plan' && i.state === 'pending') return { key: `card:${i.requestId}`, line: i.text }
      if (i.kind === 'question' && i.answers === null && !i.elsewhere) {
        return { key: `card:${i.toolUseId}`, line: i.questions[0]?.question ?? '' }
      }
    }
    return undefined
  }
  if (status !== 'idle') return undefined
  let line = ''
  let auto = false
  let turn = ''
  for (let n = top.length - 1; n >= 0; n--) {
    const i = top[n]!
    if (i.kind === 'user') {
      auto = i.auto === true
      turn = i.id
      break
    }
    if (!line && i.kind === 'agentText' && firstLine(i.text)) line = i.text
  }
  return { key: `turn:${turn}:${top.length}`, line, ...(auto ? { auto: true as const } : {}) }
}
