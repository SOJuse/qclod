import { Smartphone, X } from 'lucide-react'
import { hint } from '../../app/shortcuts'
import { DRAG_CHAT, DRAG_IN_ROW } from '../../app/paneOps'
import type { TabId, TabState } from '../../../shared/types'
import { REMOTE_STATE_LABEL } from '../../../shared/remote'
import { STATUS_LABEL } from '../../labels'
import { accountName } from '../../../shared/accounts'
import { useAccounts } from '../../accounts/useAccounts'
import { RenameField } from './RenameField'

/** The chat's Remote Control word, or null while it is off: then the row says nothing of it. */
function remoteWord(tab: TabState): string | null {
  return tab.remote && tab.remote.state !== 'off' ? REMOTE_STATE_LABEL[tab.remote.state] : null
}

/** Where the line of a row being dragged over this one is drawn. */
export type DropMark = 'before' | 'after' | null

/** What a row's keys and its drag ask of the sidebar, which owns the order and the menu. */
export interface RowReorder {
  /** Alt+Up / Alt+Down on the focused row. */
  onStep: (step: -1 | 1) => void
  onDragStart: () => void
  onDragEnd: () => void
  /** Over this row's upper half or its lower one (`after`); true — it can land here. */
  onDragOver: (after: boolean) => boolean
  onDrop: () => void
}

interface Props {
  tab: TabState
  active: boolean
  /** Shown in a pane of the split, the active one included (only the inactive ones get .is-in-pane). */
  inPane: boolean
  /** «Подробности в строках чатов»: the account, Remote Control. Off — they are in the tooltip only. */
  details?: boolean
  /** A server project's label, for the tooltip. */
  serverLabel?: string
  /** The title is being typed over. */
  renaming?: boolean
  dropMark?: DropMark
  reorder?: RowReorder
  onActivate: (id: TabId) => void
  onClose: (id: TabId) => void
  /** Double click on the title, or F2. */
  onRenameStart?: () => void
  /** The field was left with this in it; null — Esc. */
  onRenameEnd?: (title: string | null) => void
  /** Right click, or the menu key: the point to open the row's menu at. */
  onMenu?: (at: { x: number; y: number; origin: HTMLElement }) => void
}

/** True for the half of `el` under the pointer that is its lower one. */
export function lowerHalf(el: HTMLElement, clientY: number): boolean {
  const box = el.getBoundingClientRect()
  return clientY >= box.top + box.height / 2
}

/** The point a menu opens at: the pointer, or — opened by a key — the row's own corner. */
export function menuPoint(e: React.MouseEvent<HTMLElement>): { x: number; y: number; origin: HTMLElement } {
  const origin = e.currentTarget
  if (e.clientX !== 0 || e.clientY !== 0) return { x: e.clientX, y: e.clientY, origin }
  const box = origin.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.bottom, origin }
}

/**
 * One open chat under its project. It keeps the old tab's names (`tab`,
 * `.is-active`, `.tab-status`, `.tab-title`): a live chat is what a tab was.
 * A click makes it active; the middle button closes it. It can be dragged
 * onto a pane of the split (DRAG_CHAT) — that is why a press alone does not
 * activate it: the chat would take the active pane's place before the drop —
 * and up or down among the chats of its project. A double click on the title
 * or F2 renames it; the right button opens its menu.
 */
export function ChatRow({
  tab,
  active,
  inPane,
  details = false,
  serverLabel,
  renaming = false,
  dropMark = null,
  reorder,
  onActivate,
  onClose,
  onRenameStart,
  onRenameEnd,
  onMenu
}: Props): JSX.Element {
  const remote = remoteWord(tab)
  // Учётки: the chat's account, when there is more than one (a server chat's is the server's).
  const accounts = useAccounts()
  const account = accounts.accounts.length > 1 && !tab.server ? accountName(accounts, tab.accountId) : null
  return (
    <div
      data-testid="tab"
      data-tab={tab.id}
      className={`tab${active ? ' is-active' : ''}${inPane && !active ? ' is-in-pane' : ''}${
        tab.badge ? ' has-badge' : ''
      }${dropMark ? ` is-drop-${dropMark}` : ''}`}
      title={`${tab.title}\n${tab.cwd}\n${STATUS_LABEL[tab.status]}${serverLabel ? `\nСервер: ${serverLabel}` : ''}${account ? `\nУчётка: ${account}` : ''}${remote ? `\nRemote Control: ${remote}` : ''}`}
      tabIndex={0}
      draggable={!renaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_CHAT, tab.id)
        // Already a pane: a full row frames its edges for this one, since it moves rather than adds.
        if (inPane) e.dataTransfer.setData(DRAG_IN_ROW, '1')
        e.dataTransfer.effectAllowed = 'move'
        reorder?.onDragStart()
      }}
      onDragEnd={() => reorder?.onDragEnd()}
      onDragOver={(e) => {
        if (!reorder?.onDragOver(lowerHalf(e.currentTarget, e.clientY))) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={(e) => {
        if (!reorder) return
        e.preventDefault()
        reorder.onDrop()
      }}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          onClose(tab.id)
        }
      }}
      onClick={(e) => {
        if (e.button === 0) onActivate(tab.id)
      }}
      onContextMenu={(e) => {
        if (!onMenu) return
        e.preventDefault()
        onMenu(menuPoint(e))
      }}
      onKeyDown={(e) => {
        // The row's own keys only: the field and the close button have theirs.
        if (e.target !== e.currentTarget) return
        if (e.key === 'F2' && onRenameStart) onRenameStart()
        else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && reorder) {
          reorder.onStep(e.key === 'ArrowUp' ? -1 : 1)
        } else if ((e.key === 'Enter' || e.key === ' ') && !e.altKey && !e.ctrlKey && !e.metaKey) onActivate(tab.id)
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <span className={`tab-status is-${tab.status}`} aria-hidden />
      {renaming ? (
        <RenameField
          initial={tab.title}
          label="Название чата"
          testId="tab-rename"
          onCommit={(title) => onRenameEnd?.(title)}
          onCancel={() => onRenameEnd?.(null)}
        />
      ) : (
        <span
          className="tab-title"
          onDoubleClick={(e) => {
            if (!onRenameStart) return
            e.stopPropagation()
            onRenameStart()
          }}
        >
          {tab.title}
        </span>
      )}
      {details && account && (
        <span className="tab-account" data-testid="tab-account">
          {account}
        </span>
      )}
      {details && tab.remote && remote && (
        // Its own icon, not a second dot: two dots side by side read as one.
        <Smartphone
          size={11}
          className="tab-remote"
          data-testid="tab-remote"
          data-state={tab.remote.state}
          aria-label={`Remote Control: ${remote}`}
        />
      )}
      {tab.badge && <span className="tab-badge" data-testid="tab-badge" aria-hidden />}
      <button
        type="button"
        className="tab-close"
        aria-label={`Закрыть чат ${tab.title}`}
        title={hint('Закрыть чат', 'closeTab')}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onClose(tab.id)
        }}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  )
}
