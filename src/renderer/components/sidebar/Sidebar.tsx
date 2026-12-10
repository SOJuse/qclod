import { Search, SquarePen } from 'lucide-react'
import { useState } from 'react'
import { actionKeys, hint } from '../../app/shortcuts'
import type { SidebarProject } from '../../chat/sidebarModel'
import type { SessionSummary, TabId } from '../../../shared/types'
import { PAST_FIRST, PAST_STEP, ProjectGroup } from './ProjectGroup'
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
}

/**
 * The left column: projects, each with its open chats on top and its past
 * conversations below. The order of the chats here is the order of Ctrl+Tab
 * and Ctrl+1…9.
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
  onOpenSearch
}: SidebarProps): JSX.Element {
  /** How many past conversations each project shows, by project key; PAST_FIRST until «Показать ещё». */
  const [shown, setShown] = useState<Record<string, number>>({})
  /** Where «Новый чат» opens one: here, or on a server (stage 6). */
  const [where, setWhere] = useState<'local' | 'server'>('local')

  return (
    <nav className="sidebar" data-testid="sidebar" aria-label="Проекты и чаты">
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
      <div className="sidebar-list">
        {projects.map((project) => (
          <ProjectGroup
            key={project.key}
            project={project}
            activeTabId={activeTabId}
            paneTabIds={paneTabIds}
            shown={shown[project.key] ?? PAST_FIRST}
            onActivate={onActivate}
            onClose={onClose}
            onNewChat={onNewChat}
            onOpenPast={(cwd, s) => onOpenPast(cwd, s, project.remote?.hostId)}
            onToggle={(collapsed) => onToggleProject(project.cwd, collapsed, project.remote?.hostId)}
            onForget={() => onForget(project.cwd, project.remote?.hostId)}
            onRetryPast={() => onRetryPast(project.cwd, project.remote?.hostId)}
            onMore={() => {
              setShown((all) => ({ ...all, [project.key]: (all[project.key] ?? PAST_FIRST) + PAST_STEP }))
              onMore?.(project.cwd)
            }}
          />
        ))}
      </div>
      {onOpenVpnSettings && <VpnButton onOpenSettings={onOpenVpnSettings} />}
    </nav>
  )
}
