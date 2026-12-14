import { ChevronRight, Ellipsis, Plus } from 'lucide-react'
import type { SidebarProject } from '../../chat/sidebarModel'
import type { SessionSummary, TabId, TabState } from '../../../shared/types'
import { reasonOf } from '../../ui/StateView'
import { ChatRow, lowerHalf, menuPoint, type DropMark, type RowReorder } from './ChatRow'
import { PastRow } from './PastRow'

/** How many past conversations a project shows at first, and how many more each «Показать ещё» adds. */
export const PAST_FIRST = 5
export const PAST_STEP = 20

/** The drag of a project's row, up or down the sidebar: the data is its key. Nothing else takes it. */
export const DRAG_PROJECT = 'application/x-qclod-project'

/** Where a menu opens: a point of the window, and what gets the focus back. */
export interface MenuAt {
  x: number
  y: number
  origin: HTMLElement
}

interface Props {
  project: SidebarProject
  activeTabId: TabId
  paneTabIds: TabId[]
  /** How many past conversations are shown. */
  shown: number
  /** «Прошлые чаты в боковой панели». Off: the project is its row and its open chats. */
  showPast: boolean
  /** «Подробности в строках чатов». */
  details: boolean
  /** The chat whose title is being typed over, if it is one of this project's. */
  renamingChat: TabId | null
  /** The past conversation whose title is being typed over, likewise. */
  renamingPast: string | null
  /** A dragged chat would land before this one of the project's; null — last; undefined — not here. */
  chatDropBefore: TabId | null | undefined
  /** A dragged project would land above this one, or below it. */
  dropMark: DropMark
  /** The project's own drag and Alt+Up / Alt+Down. */
  reorder: RowReorder
  chatReorder: (id: TabId) => RowReorder
  onActivate: (id: TabId) => void
  onClose: (id: TabId) => void
  onNewChat: (cwd: string, hostId?: string) => void
  onOpenPast: (cwd: string, session: SessionSummary) => void
  onToggle: (collapsed: boolean) => void
  onRetryPast: () => void
  onMore: () => void
  onRenameChat: (id: TabId, title: string | null | undefined) => void
  onRenamePast: (session: SessionSummary, title: string | null | undefined) => void
  onChatMenu: (tab: TabState, at: MenuAt) => void
  onPastMenu: (session: SessionSummary, at: MenuAt) => void
  onProjectMenu: (at: MenuAt) => void
}

/**
 * One project: its row (fold, «+», menu), then its open chats, then — when
 * the sidebar shows them — its past conversations. A folded project is its
 * row alone. The row can be dragged up or down among the projects.
 */
export function ProjectGroup({
  project,
  activeTabId,
  paneTabIds,
  shown,
  showPast,
  details,
  renamingChat,
  renamingPast,
  chatDropBefore,
  dropMark,
  reorder,
  chatReorder,
  onActivate,
  onClose,
  onNewChat,
  onOpenPast,
  onToggle,
  onRetryPast,
  onMore,
  onRenameChat,
  onRenamePast,
  onChatMenu,
  onPastMenu,
  onProjectMenu
}: Props): JSX.Element {
  const { cwd, name, collapsed, chats, past, remote } = project
  const fold = collapsed ? `Развернуть ${name}` : `Свернуть ${name}`
  const lastChat = chats[chats.length - 1]?.id
  const markOf = (id: TabId): DropMark => {
    if (chatDropBefore === undefined) return null
    if (chatDropBefore === id) return 'before'
    return chatDropBefore === null && id === lastChat ? 'after' : null
  }
  return (
    <div
      className={`project-group${dropMark ? ` is-drop-${dropMark}` : ''}`}
      onDragOver={(e) => {
        if (!reorder.onDragOver(lowerHalf(e.currentTarget, e.clientY))) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={(e) => {
        e.preventDefault()
        reorder.onDrop()
      }}
    >
      <div
        data-testid="project"
        data-key={project.key}
        className="project-row"
        // With the details off the server's label is said here.
        title={remote && !details ? `${cwd}\nСервер: ${remote.label}` : cwd}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_PROJECT, project.key)
          e.dataTransfer.effectAllowed = 'move'
          reorder.onDragStart()
        }}
        onDragEnd={() => reorder.onDragEnd()}
        // The name folds too; the buttons in the row do their own thing.
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) onToggle(!collapsed)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          onProjectMenu(menuPoint(e))
        }}
        // Alt+Up / Alt+Down on any of the row's buttons moves the project.
        onKeyDown={(e) => {
          if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
          e.preventDefault()
          e.stopPropagation()
          reorder.onStep(e.key === 'ArrowUp' ? -1 : 1)
        }}
      >
        <button
          type="button"
          className="project-toggle"
          data-testid="project-toggle"
          aria-expanded={!collapsed}
          aria-label={fold}
          title={fold}
          onClick={() => onToggle(!collapsed)}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
        <span className="project-name">{name}</span>
        {remote && details && (
          <span className="project-remote" data-testid="project-remote" data-color={remote.color}>
            {remote.label}
          </span>
        )}
        <button
          type="button"
          className="project-action"
          data-testid="project-new-chat"
          aria-label={`Новый чат в ${name}`}
          title={`Новый чат в ${name}`}
          onClick={() => onNewChat(cwd, remote?.hostId)}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="project-action"
          data-testid="project-menu"
          aria-haspopup="menu"
          aria-label={`Меню проекта ${name}`}
          title={`Меню проекта ${name}`}
          onClick={(e) => {
            // Under the button, as its own list would be.
            const box = e.currentTarget.getBoundingClientRect()
            onProjectMenu({ x: box.left, y: box.bottom, origin: e.currentTarget })
          }}
        >
          <Ellipsis size={14} aria-hidden="true" />
        </button>
      </div>

      {!collapsed && (
        <>
          {chats.map((tab) => (
            <ChatRow
              key={tab.id}
              tab={tab}
              active={tab.id === activeTabId}
              inPane={paneTabIds.includes(tab.id)}
              details={details}
              {...(remote ? { serverLabel: remote.label } : {})}
              renaming={renamingChat === tab.id}
              dropMark={markOf(tab.id)}
              reorder={chatReorder(tab.id)}
              onActivate={onActivate}
              onClose={onClose}
              onRenameStart={() => onRenameChat(tab.id, undefined)}
              onRenameEnd={(title) => onRenameChat(tab.id, title)}
              onMenu={(at) => onChatMenu(tab, at)}
            />
          ))}
          {showPast && (
            <PastList
              cwd={cwd}
              past={past}
              shown={shown}
              renaming={renamingPast}
              onOpen={(s) => onOpenPast(cwd, s)}
              onRetry={onRetryPast}
              onMore={onMore}
              onRename={onRenamePast}
              onMenu={onPastMenu}
            />
          )}
        </>
      )}
    </div>
  )
}

function PastList({
  cwd,
  past,
  shown,
  renaming,
  onOpen,
  onRetry,
  onMore,
  onRename,
  onMenu
}: {
  cwd: string
  past: SidebarProject['past']
  shown: number
  renaming: string | null
  onOpen: (session: SessionSummary) => void
  onRetry: () => void
  onMore: () => void
  onRename: (session: SessionSummary, title: string | null | undefined) => void
  onMenu: (session: SessionSummary, at: MenuAt) => void
}): JSX.Element | null {
  if (past === null) return null
  if (past === 'loading') {
    return (
      <p className="sidebar-note" data-state="loading" role="status">
        Загружаю…
      </p>
    )
  }
  if (!Array.isArray(past)) {
    return (
      <div className="sidebar-note is-error" data-state="error" role="alert">
        <span>Не удалось прочитать историю</span>
        {/* Without Electron's «Error invoking remote method» wrapping. */}
        <span className="sidebar-note-why">{reasonOf(past.error)}</span>
        <button type="button" className="sidebar-link" title="Повторить" onClick={onRetry}>
          Повторить
        </button>
      </div>
    )
  }
  if (past.length === 0) return null
  return (
    <>
      <div className="sidebar-past-head" data-testid="sidebar-past-head">
        Прошлые
      </div>
      {past.slice(0, shown).map((session) => (
        <PastRow
          key={session.id}
          cwd={cwd}
          session={session}
          renaming={renaming === session.id}
          onOpen={onOpen}
          onRenameStart={() => onRename(session, undefined)}
          onRenameEnd={(title) => onRename(session, title)}
          onMenu={(at) => onMenu(session, at)}
        />
      ))}
      {past.length > shown && (
        <button
          type="button"
          className="sidebar-link sidebar-more"
          data-testid="sidebar-more"
          title="Показать ещё"
          onClick={onMore}
        >
          Показать ещё
        </button>
      )}
    </>
  )
}
