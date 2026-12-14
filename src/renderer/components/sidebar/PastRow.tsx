import { shortWhen } from '../../../shared/format'
import type { SessionSummary } from '../../../shared/types'
import { DRAG_SESSION } from '../../app/paneOps'
import { menuPoint } from './ChatRow'
import { RenameField } from './RenameField'

/** How long a title made from the first message may be. */
const FIRST_MESSAGE_CHARS = 60

/** The row's words: the session's title, or the start of what was asked in it. */
export function pastLabel(session: SessionSummary): string {
  return session.title.trim() || session.firstMessage.trim().slice(0, FIRST_MESSAGE_CHARS)
}

interface Props {
  /** The project's folder: a dragged row opens there. */
  cwd: string
  session: SessionSummary
  /** The title is being typed over. */
  renaming?: boolean
  onOpen: (session: SessionSummary) => void
  /** F2 on the row. */
  onRenameStart?: () => void
  /** The field was left with this in it; null — Esc. */
  onRenameEnd?: (title: string | null) => void
  /** Right click, or the menu key: the point to open the row's menu at. */
  onMenu?: (at: { x: number; y: number; origin: HTMLElement }) => void
}

/**
 * A past conversation of the project: its title on the left, when it was last
 * touched on the right. It can be dragged onto a pane of the split
 * (DRAG_SESSION); the right button opens its menu, F2 renames it.
 */
export function PastRow({ cwd, session, renaming = false, onOpen, onRenameStart, onRenameEnd, onMenu }: Props): JSX.Element {
  const label = pastLabel(session)
  if (renaming) {
    // A field cannot live in a button: while it is typed in, the row is a plain one.
    return (
      <div className="past-row is-renaming" data-testid="sidebar-session">
        <RenameField
          initial={label}
          label="Название разговора"
          testId="past-rename"
          onCommit={(title) => onRenameEnd?.(title)}
          onCancel={() => onRenameEnd?.(null)}
        />
      </div>
    )
  }
  return (
    <button
      type="button"
      className="past-row"
      data-testid="sidebar-session"
      data-session={session.id}
      title={`Открыть разговор: ${label}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_SESSION, JSON.stringify({ cwd, sessionId: session.id, title: session.title }))
        e.dataTransfer.effectAllowed = 'move'
      }}
      onClick={() => onOpen(session)}
      onContextMenu={(e) => {
        if (!onMenu) return
        e.preventDefault()
        onMenu(menuPoint(e))
      }}
      onKeyDown={(e) => {
        if (e.key !== 'F2' || !onRenameStart) return
        e.preventDefault()
        onRenameStart()
      }}
    >
      <span className="past-title">{label}</span>
      <span className="past-when">{shortWhen(session.updatedAt)}</span>
    </button>
  )
}
