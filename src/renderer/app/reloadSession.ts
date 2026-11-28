import { create } from 'zustand'
import type { TabId, TabState } from '../../shared/types'
import { useAppStore } from '../state/useAppStore'

export const RELOAD_TEXTS = {
  label: 'Перезапустить сессию',
  title: 'Перезапустить сессию — Claude Code перезапустится и продолжит этот разговор',
  ask: 'Агент работает. Перезапустить сейчас?',
  confirm: 'Перезапустить',
  cancel: 'Отмена'
} as const

/** The chat whose «Перезапустить сессию» waits for a «да»: one at a time, in memory only. */
export const useReloadAsk = create<{ tabId: TabId | null; set: (tabId: TabId | null) => void }>((set) => ({
  tabId: null,
  set: (tabId) => set({ tabId })
}))

/** A server chat's process lives in its relay: there is no restart of it from here (the button is hidden). */
export function canReload(tab: Pick<TabState, 'server'> | undefined): boolean {
  return tab !== undefined && tab.server === undefined
}

/** Working, or a card waits for an answer: the restart would cut it short, so it asks first. */
export function reloadNeedsAsk(tab: Pick<TabState, 'status'>): boolean {
  return tab.status === 'busy' || tab.status === 'waiting'
}

/**
 * The same conversation in a new Claude Code process: new MCP servers,
 * plugins and settings are read on the way up, the ribbon stays. The new
 * session's panel replaces the old one's whole, as after «Повторить».
 */
export function reloadSession(tabId: TabId): Promise<void> {
  useReloadAsk.getState().set(null)
  return window.qclod
    .reloadTab(tabId)
    .then(() => window.qclod.panel(tabId))
    .then((snapshot) => useAppStore.getState().setPanelSnapshot(tabId, snapshot))
    .catch(() => undefined)
}

/** The header's button and the Ctrl+K row: at once when idle, else the question first. */
export function requestReload(tabId: TabId): void {
  const tab = useAppStore.getState().tabs.find((t) => t.id === tabId)
  if (!tab || !canReload(tab)) return
  if (reloadNeedsAsk(tab)) useReloadAsk.getState().set(tabId)
  else void reloadSession(tabId)
}
