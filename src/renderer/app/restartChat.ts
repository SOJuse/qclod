import { projectKey } from '../../shared/projects'
import type { TabId } from '../../shared/types'
import { useAppStore } from '../state/useAppStore'

/**
 * A folder's past conversations changed (a chat closed, a conversation let go
 * of): its list is read again — where the sidebar shows it («Прошлые чаты в
 * боковой панели») or it was read already (the search). Hidden and never
 * asked for, nothing reads it.
 */
export function rereadHistory(cwd: string | undefined): void {
  if (!cwd) return
  const state = useAppStore.getState()
  const read = state.historyByProject[projectKey(cwd)] !== undefined
  if (state.settings?.sidebarPast || read) state.loadProjectHistory(cwd, true)
}

/**
 * «Начать заново»: a new session in the same chat. Its panel replaces the old
 * one's whole — the cost and limits are not this session's; the snapshot
 * outranks them. The old conversation is a past one now, so the project's
 * history is read again, as after closing a chat (S2-R18).
 */
export function restartChat(tabId: TabId): Promise<void> {
  const cwd = useAppStore.getState().tabs.find((t) => t.id === tabId)?.cwd
  return window.qclod
    .restartTab(tabId)
    .then(() => {
      rereadHistory(cwd)
      return window.qclod.panel(tabId)
    })
    .then((snapshot) => useAppStore.getState().setPanelSnapshot(tabId, snapshot))
}
