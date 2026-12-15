import { Search, SquarePen } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { actionKeys, hint } from '../../app/shortcuts'
import { dropBefore, stepBefore, type SidebarProject } from '../../chat/sidebarModel'
import type { SessionSummary, TabId, TabState } from '../../../shared/types'
import { ContextMenu, type ContextMenuItem } from '../ContextMenu'
import type { DropMark, RowReorder } from './ChatRow'
import { pastLabel } from './PastRow'
import { PAST_FIRST, PAST_STEP, ProjectGroup, type MenuAt } from './ProjectGroup'
import { VpnButton } from './VpnButton'
import './Sidebar.css'

export interface SidebarProps {
  projects: SidebarProject[]
  activeTabId: TabId
  /** The chats shown in the split's panes. */
  paneTabIds: TabId[]
  onActivate: (id: TabId) => void
  onClose: (id: TabId) => void
  /** With a folder, a new chat there; without one, the folder is asked for. */
  /** `hostId`: a new chat in that folder of a server (stage 6). */
  onNewChat: (cwd?: string, hostId?: string) => void
  /** Stage 6: «Новый чат» on a server — the servers' sheet. Without it there is no switch. */
  onNewServerChat?: () => void
  onOpenPast: (cwd: string, session: SessionSummary, hostId?: string) => void
  onToggleProject: (cwd: string, collapsed: boolean, hostId?: string) => void
  onForget: (cwd: string, hostId?: string) => void
  /** «Повторить» under a history that could not be read. */
  onRetryPast: (cwd: string, hostId?: string) => void
  /** «Показать ещё» was pressed; the sidebar itself shows the next rows. */
  onMore?: (cwd: string) => void
  /** 1.0.1: vpn — «Настройки VPN» from the row at the foot. Without it there is no row. */
  onOpenVpnSettings?: () => void
  /** The ⌘K / Ctrl+K window, from a field-like row at the top: the one search, in sight. */
  onOpenSearch?: () => void
  /** «Прошлые чаты в боковой панели»: each project lists its past conversations. Off by default. */
  showPast?: boolean
  /** «Подробности в строках чатов»: the account, Remote Control, the server's chip. Off by default. */
  details?: boolean
  /** «Показать / Скрыть прошлые чаты» in a project's menu. Without it there is no such item. */
  onTogglePast?: (show: boolean) => void
  /** «Переименовать»: the chat's new title; empty — back to the automatic one. Without it nothing renames. */
  onRenameChat?: (id: TabId, title: string) => void
  /** «Переименовать» on a past conversation of a local project. */
  onRenamePast?: (cwd: string, session: SessionSummary, title: string) => void
  /** The chat goes before `beforeId` among the chats of its project, or last (null). Without it nothing reorders. */
  onMoveChat?: (id: TabId, beforeId: TabId | null) => void
  /** The project (by key) goes before `beforeKey`, or last (null). */
  onMoveProject?: (key: string, beforeKey: string | null) => void
}

/** What is being dragged up or down the sidebar. */
type Dragged = { kind: 'chat'; id: TabId; project: string } | { kind: 'project'; key: string }
/** Where it would land: the row it goes before; null — last. */
type Landing = { kind: 'chat'; project: string; before: TabId | null } | { kind: 'project'; before: string | null }
/** The title being typed over. */
type Renaming = { kind: 'chat'; id: TabId } | { kind: 'past'; project: string; sessionId: string }

function sameLanding(a: Landing | null, b: Landing | null): boolean {
  if (a === null || b === null) return a === b
  if (a.kind !== b.kind || a.before !== b.before) return false
  return a.kind !== 'chat' || (b.kind === 'chat' && a.project === b.project)
}

/** F2 anywhere renames the active chat, except where the key or the focus belongs to something else. */
function renameKeyIsOurs(ev: KeyboardEvent): boolean {
  if (ev.key !== 'F2' || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false
  const target = ev.target instanceof Element ? ev.target : null
  if (!target) return true
  if (target.closest('[role="dialog"], [role="menu"], .xterm')) return false
  return !(target instanceof HTMLInputElement)
}

/**
 * The left column: projects, each with its open chats and — when asked for —
 * its past conversations below. The order of the chats here is the order of
 * Ctrl+Tab and Ctrl+1…9; chats and projects are dragged, or moved with
 * Alt+Up / Alt+Down, into the order the person wants. The title being typed
 * over, the open menu and the drag are the sidebar's own.
 */
export function Sidebar({
  projects,
  activeTabId,
  paneTabIds,
  onActivate,
  onClose,
  onNewChat,
  onOpenPast,
  onToggleProject,
  onForget,
  onRetryPast,
  onMore,
  onNewServerChat,
  onOpenVpnSettings,
  onOpenSearch,
  showPast = false,
  details = false,
  onTogglePast,
  onRenameChat,
  onRenamePast,
  onMoveChat,
  onMoveProject
}: SidebarProps): JSX.Element {
  /** How many past conversations each project shows, by project key; PAST_FIRST until «Показать ещё». */
  const [shown, setShown] = useState<Record<string, number>>({})
  /** Where «Новый чат» opens one: here, or on a server (stage 6). */
  const [where, setWhere] = useState<'local' | 'server'>('local')
  const [renaming, setRenaming] = useState<Renaming | null>(null)
  const [menu, setMenu] = useState<(MenuAt & { label: string; items: ContextMenuItem[] }) | null>(null)
  const dragged = useRef<Dragged | null>(null)
  const [landing, setLanding] = useState<Landing | null>(null)
  const root = useRef<HTMLElement | null>(null)
  /** The row to give the focus back to once the list is drawn again: a moved row is put in again. */
  const refocus = useRef<{ chat: TabId } | { project: string } | null>(null)

  /** The chat's row, or the fold button of the project's: what the keyboard holds on to. */
  const rowOf = (of: { chat: TabId } | { project: string }): HTMLElement | null => {
    const all = [...(root.current?.querySelectorAll<HTMLElement>('chat' in of ? '[data-tab]' : '[data-key]') ?? [])]
    if ('chat' in of) return all.find((el) => el.dataset['tab'] === of.chat) ?? null
    const row = all.find((el) => el.dataset['key'] === of.project)
    return row?.querySelector<HTMLElement>('[data-testid="project-toggle"]') ?? null
  }

  useEffect(() => {
    const moved = refocus.current
    if (!moved) return
    refocus.current = null
    rowOf(moved)?.focus()
  }, [projects])

  // F2 with the focus in the chat renames the active one, as it does on its row.
  const canRename = onRenameChat !== undefined
  useEffect(() => {
    if (!canRename) return
    const onKey = (ev: KeyboardEvent): void => {
      // Only a chat whose row is in sight: a folded project has nowhere to type.
      if (!renameKeyIsOurs(ev) || !activeTabId || !rowOf({ chat: activeTabId })) return
      ev.preventDefault()
      setRenaming({ kind: 'chat', id: activeTabId })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canRename, activeTabId])

  const land = useCallback((next: Landing | null): void => {
    setLanding((was) => (sameLanding(was, next) ? was : next))
  }, [])
  const endDrag = useCallback((): void => {
    dragged.current = null
    setLanding(null)
  }, [])

  const stepChat = (project: SidebarProject, id: TabId, step: -1 | 1): void => {
    const ids = project.chats.map((c) => c.id)
    const before = stepBefore(ids, id, step)
    if (before === undefined || !onMoveChat) return
    refocus.current = { chat: id }
    onMoveChat(id, before)
  }
  const stepProject = (key: string, step: -1 | 1): void => {
    const keys = projects.map((p) => p.key)
    const before = stepBefore(keys, key, step)
    if (before === undefined || !onMoveProject) return
    refocus.current = { project: key }
    onMoveProject(key, before)
  }

  const chatReorder = (project: SidebarProject, id: TabId): RowReorder => ({
    onStep: (step) => stepChat(project, id, step),
    onDragStart: () => {
      dragged.current = { kind: 'chat', id, project: project.key }
    },
    onDragEnd: endDrag,
    onDragOver: (after) => {
      const from = dragged.current
      // A chat stays in its project: its folder is what puts it there.
      if (!onMoveChat || from?.kind !== 'chat' || from.project !== project.key) return false
      const ids = project.chats.map((c) => c.id)
      const before = dropBefore(ids, from.id, id, after)
      land(before === undefined ? null : { kind: 'chat', project: project.key, before })
      return true
    },
    onDrop: () => {
      const from = dragged.current
      if (from?.kind !== 'chat') return
      if (landing?.kind === 'chat') onMoveChat?.(from.id, landing.before)
      endDrag()
    }
  })
  const projectReorder = (project: SidebarProject): RowReorder => ({
    onStep: (step) => stepProject(project.key, step),
    onDragStart: () => {
      dragged.current = { kind: 'project', key: project.key }
    },
    onDragEnd: endDrag,
    onDragOver: (after) => {
      const from = dragged.current
      if (!onMoveProject || from?.kind !== 'project') return false
      const keys = projects.map((p) => p.key)
      const before = dropBefore(keys, from.key, project.key, after)
      land(before === undefined ? null : { kind: 'project', before })
      return true
    },
    onDrop: () => {
      const from = dragged.current
      if (from?.kind !== 'project') return
      if (landing?.kind === 'project') onMoveProject?.(from.key, landing.before)
      endDrag()
    }
  })
  const projectMark = (project: SidebarProject, last: boolean): DropMark => {
    if (landing?.kind !== 'project') return null
    if (landing.before === project.key) return 'before'
    return landing.before === null && last ? 'after' : null
  }

  /** `title`: undefined — the field opens; null — Esc; a string — what the field was left with. */
  const renameChat = (tab: TabState | undefined, title: string | null | undefined): void => {
    if (!tab || !onRenameChat) return
    if (title === undefined) return setRenaming({ kind: 'chat', id: tab.id })
    setRenaming(null)
    // Left as it was: nothing is the person's own yet.
    if (title !== null && title.trim() !== tab.title) onRenameChat(tab.id, title.trim())
  }
  const renamePast = (project: SidebarProject, session: SessionSummary, title: string | null | undefined): void => {
    // A server's conversations are named there: its relay has no way to rename.
    if (!onRenamePast || project.remote) return
    if (title === undefined) return setRenaming({ kind: 'past', project: project.key, sessionId: session.id })
    setRenaming(null)
    const clean = title?.trim() ?? ''
    if (clean !== '' && clean !== pastLabel(session)) onRenamePast(project.cwd, session, clean)
  }

  const moveItems = (up: (() => void) | null, down: (() => void) | null): ContextMenuItem[] => [
    { id: 'up', label: 'Выше', keys: 'Alt+Вверх', testId: 'menu-up', disabled: !up, run: () => up?.() },
    { id: 'down', label: 'Ниже', keys: 'Alt+Вниз', testId: 'menu-down', disabled: !down, run: () => down?.() }
  ]
  const openChatMenu = (project: SidebarProject, tab: TabState, at: MenuAt): void => {
    const ids = project.chats.map((c) => c.id)
    const can = (step: -1 | 1): (() => void) | null =>
      onMoveChat && stepBefore(ids, tab.id, step) !== undefined ? () => stepChat(project, tab.id, step) : null
    setMenu({
      ...at,
      label: `Чат ${tab.title}`,
      items: [
        {
          id: 'rename',
          label: 'Переименовать',
          keys: 'F2',
          testId: 'menu-rename',
          disabled: !onRenameChat,
          run: () => renameChat(tab, undefined)
        },
        ...moveItems(can(-1), can(1)),
        { id: 'close', label: 'Закрыть', testId: 'menu-close', run: () => onClose(tab.id) },
        {
          id: 'close-others',
          label: 'Закрыть остальные в проекте',
          testId: 'menu-close-others',
          disabled: ids.length < 2,
          run: () => {
            for (const id of ids) if (id !== tab.id) onClose(id)
          }
        }
      ]
    })
  }
  const openPastMenu = (project: SidebarProject, session: SessionSummary, at: MenuAt): void => {
    setMenu({
      ...at,
      label: `Разговор ${pastLabel(session)}`,
      items: [
        {
          id: 'open',
          label: 'Открыть',
          testId: 'menu-open',
          run: () => onOpenPast(project.cwd, session, project.remote?.hostId)
        },
        {
          id: 'rename',
          label: 'Переименовать',
          keys: 'F2',
          testId: 'menu-rename',
          disabled: !onRenamePast || project.remote !== undefined,
          run: () => renamePast(project, session, undefined)
        }
      ]
    })
  }
  const openProjectMenu = (project: SidebarProject, at: MenuAt): void => {
    const keys = projects.map((p) => p.key)
    const can = (step: -1 | 1): (() => void) | null =>
      onMoveProject && stepBefore(keys, project.key, step) !== undefined ? () => stepProject(project.key, step) : null
    const hostId = project.remote?.hostId
    const past: ContextMenuItem[] = onTogglePast
      ? [
          {
            id: 'past',
            label: showPast ? 'Скрыть прошлые чаты' : 'Показать прошлые чаты',
            testId: 'menu-past',
            run: () => onTogglePast(!showPast)
          }
        ]
      : []
    setMenu({
      ...at,
      label: `Проект ${project.name}`,
      items: [
        { id: 'new-chat', label: 'Новый чат', testId: 'menu-new-chat', run: () => onNewChat(project.cwd, hostId) },
        ...moveItems(can(-1), can(1)),
        {
          id: 'fold',
          label: project.collapsed ? 'Развернуть' : 'Свернуть',
          testId: 'menu-fold',
          run: () => onToggleProject(project.cwd, !project.collapsed, hostId)
        },
        ...past,
        {
          id: 'forget',
          label: 'Убрать из списка',
          testId: 'project-forget',
          // A project with open chats stays: its chats are what puts it here.
          disabled: project.chats.length > 0,
          run: () => onForget(project.cwd, hostId)
        }
      ]
    })
  }

  return (
    <nav ref={root} className="sidebar" data-testid="sidebar" aria-label="Проекты и чаты">
      <div className="sidebar-head">
        <button
          type="button"
          className="sidebar-new"
          data-testid="tab-new"
          title={hint('Новый чат в другой папке', 'newTab')}
          onClick={() => (where === 'server' && onNewServerChat ? onNewServerChat() : onNewChat())}
        >
          <SquarePen size={14} aria-hidden="true" />
          Новый чат
        </button>
        {onOpenSearch && (
          <button
            type="button"
            className="sidebar-search"
            data-testid="sidebar-search"
            title={hint('Поиск: чаты, проекты, история, файлы, шаблоны, действия', 'actions')}
            onClick={onOpenSearch}
          >
            <Search size={14} aria-hidden="true" />
            <span className="sidebar-search-text">Поиск</span>
            <kbd className="sidebar-search-keys">{actionKeys('actions')}</kbd>
          </button>
        )}
        {onNewServerChat && (
          <div className="sidebar-where" role="radiogroup" aria-label="Где новый чат">
            <button
              type="button"
              role="radio"
              aria-checked={where === 'local'}
              className={`sidebar-where-option${where === 'local' ? ' is-on' : ''}`}
              data-testid="new-chat-local"
              title="Новый чат на этом компьютере"
              onClick={() => setWhere('local')}
            >
              Локально
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={where === 'server'}
              className={`sidebar-where-option${where === 'server' ? ' is-on' : ''}`}
              data-testid="new-chat-server"
              title="Новый чат на сервере"

              onClick={() => setWhere('server')}
            >
              Сервер
            </button>
          </div>
        )}
      </div>
      <div
        className="sidebar-list"
        // Out of the list: the line goes; the drag itself is still on.
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLanding(null)
        }}
      >
        {projects.map((project, index) => (
          <ProjectGroup
            key={project.key}
            project={project}
            activeTabId={activeTabId}
            paneTabIds={paneTabIds}
            shown={shown[project.key] ?? PAST_FIRST}
            showPast={showPast}
            details={details}
            renamingChat={renaming?.kind === 'chat' ? renaming.id : null}
            renamingPast={renaming?.kind === 'past' && renaming.project === project.key ? renaming.sessionId : null}
            chatDropBefore={landing?.kind === 'chat' && landing.project === project.key ? landing.before : undefined}
            dropMark={projectMark(project, index === projects.length - 1)}
            reorder={projectReorder(project)}
            chatReorder={(id) => chatReorder(project, id)}
            onActivate={onActivate}
            onClose={onClose}
            onNewChat={onNewChat}
            onOpenPast={(cwd, s) => onOpenPast(cwd, s, project.remote?.hostId)}
            onToggle={(collapsed) => onToggleProject(project.cwd, collapsed, project.remote?.hostId)}
            onRetryPast={() => onRetryPast(project.cwd, project.remote?.hostId)}
            onMore={() => {
              setShown((all) => ({ ...all, [project.key]: (all[project.key] ?? PAST_FIRST) + PAST_STEP }))
              onMore?.(project.cwd)
            }}
            onRenameChat={(id, title) =>
              renameChat(
                project.chats.find((c) => c.id === id),
                title
              )
            }
            onRenamePast={(session, title) => renamePast(project, session, title)}
            onChatMenu={(tab, at) => openChatMenu(project, tab, at)}
            onPastMenu={(session, at) => openPastMenu(project, session, at)}
            onProjectMenu={(at) => openProjectMenu(project, at)}
          />
        ))}
      </div>
      {onOpenVpnSettings && <VpnButton onOpenSettings={onOpenVpnSettings} />}
      {menu && (
        <ContextMenu
          key={`${menu.label}:${menu.x}:${menu.y}`}
          label={menu.label}
          items={menu.items}
          x={menu.x}
          y={menu.y}
          testId="sidebar-menu"
          onClose={(back) => {
            const { origin } = menu
            setMenu(null)
            if (back && origin.isConnected) origin.focus()
          }}
        />
      )}
    </nav>
  )
}
