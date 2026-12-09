// Учётки: the window's copy of the accounts list — one subscription, shared.
import { useEffect, useState } from 'react'
import { EMPTY_ACCOUNTS, type AccountsView } from '../../shared/accounts'
import type { TabId } from '../../shared/types'
import { useAppStore } from '../state/useAppStore'

let current: AccountsView = EMPTY_ACCOUNTS
const listeners = new Set<(v: AccountsView) => void>()
let subscribed = false

function set(v: AccountsView): void {
  if (!v || !Array.isArray(v.accounts)) return
  current = v
  listeners.forEach((cb) => cb(v))
}

function ensure(): void {
  // A window without the bridge (a unit test's) has only «Основная».
  if (subscribed || typeof window === 'undefined' || typeof window.qclod?.accounts?.onChanged !== 'function') return
  subscribed = true
  window.qclod.accounts.onChanged(set)
  void window.qclod.accounts.get().then(set, () => undefined)
}

export function useAccounts(): AccountsView {
  const [v, setV] = useState<AccountsView>(current)
  useEffect(() => {
    ensure()
    listeners.add(setV)
    setV(current)
    return () => {
      listeners.delete(setV)
    }
  }, [])
  return v
}

/** The list as last heard, outside React (Ctrl+K builds its rows from it). */
export function accountsNow(): AccountsView {
  ensure()
  return current
}

/** Calls that answer with a fresh list update everyone at once. */
export const accountActions = {
  refresh: () => window.qclod.accounts.refresh().then(set),
  add: (name: string, starter: boolean) => window.qclod.accounts.add(name, starter).then(set),
  rename: (id: string, name: string) => window.qclod.accounts.rename(id, name).then(set),
  remove: (id: string) => window.qclod.accounts.remove(id).then(set),
  move: (id: string, by: -1 | 1) => window.qclod.accounts.move(id, by).then(set),
  setOptions: (o: { defaultId?: string; switchOnLimit?: boolean }) => window.qclod.accounts.setOptions(o).then(set),
  logout: (id: string, confirmed?: boolean) => window.qclod.accounts.logout(id, confirmed).then(set)
}

/**
 * The chat goes on under another account. Its new session's panel replaces
 * the old one's whole, as after «Перезапустить сессию».
 */
export function switchChatAccount(tabId: TabId, accountId: string): Promise<void> {
  return window.qclod.accounts
    .setTab(tabId, accountId)
    .then(() => window.qclod.panel(tabId))
    .then((snapshot) => useAppStore.getState().setPanelSnapshot(tabId, snapshot))
    .catch(() => undefined)
}

/** A new chat in `cwd` under the account, made active. */
export function newChatWithAccount(cwd: string, accountId: string, activate: (id: TabId) => void): void {
  void window.qclod.accounts.newChat(cwd, accountId).then((tab) => {
    if (tab) activate(tab.id)
  })
}

/** «Почта · план» or what is known instead. */
export function accountLine(a: { loggedIn: boolean | null; email?: string; plan?: string }): string {
  if (a.loggedIn === true) return [a.email, a.plan].filter(Boolean).join(' · ') || 'вход выполнен'
  if (a.loggedIn === false) return 'вход не выполнен'
  return 'не удалось узнать'
}
