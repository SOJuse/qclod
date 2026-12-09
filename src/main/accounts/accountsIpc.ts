// Учётки: что окно может попросить у списка учёток и у чатов.
import { ipcMain } from 'electron'
import { CHANNELS } from '../../shared/channels'
import { MAIN_ACCOUNT_ID, type AccountsView } from '../../shared/accounts'
import type { TabId, TabState } from '../../shared/types'
import type { AccountService } from './AccountService'
import { isAccountId } from './profiles'

export interface AccountsIpcDeps {
  accounts: Pick<
    AccountService,
    | 'view'
    | 'refresh'
    | 'add'
    | 'rename'
    | 'remove'
    | 'move'
    | 'setOptions'
    | 'login'
    | 'loginCode'
    | 'cancelLogin'
    | 'logout'
    | 'has'
  >
  /** The tabs, and the move of one to another account (TabController). */
  tabs: () => TabState[]
  switchTab: (tabId: TabId, accountId: string) => Promise<'resumed' | 'fresh' | false>
  /** What a chat's swap cancels first: its open permission questions. */
  beforeSwitch?: (tabId: TabId) => void
  /** A new local chat in `cwd` under the account. */
  newChat: (cwd: string, accountId: string) => TabState | null
}

function str(value: unknown, max = 200): string | null {
  return typeof value === 'string' && value !== '' && value.length <= max ? value : null
}

function accountId(value: unknown): string | null {
  return isAccountId(value) ? value : null
}

/** The handlers, as plain functions: the unit tests call them without Electron. */
export function accountsHandlers(deps: AccountsIpcDeps) {
  const { accounts } = deps
  return {
    get: (): AccountsView => accounts.view(),
    refresh: async (): Promise<AccountsView> => {
      await accounts.refresh()
      return accounts.view()
    },
    add: (name: unknown, starter: unknown): AccountsView => {
      accounts.add(name, starter !== false)
      return accounts.view()
    },
    rename: (id: unknown, name: unknown): AccountsView => {
      const key = accountId(id)
      if (key) accounts.rename(key, name)
      return accounts.view()
    },
    /** Its chats go back to «Основная» first, each with its conversation. */
    remove: async (id: unknown): Promise<AccountsView> => {
      const key = accountId(id)
      if (!key || key === MAIN_ACCOUNT_ID || !accounts.has(key)) return accounts.view()
      for (const tab of deps.tabs().filter((t) => t.accountId === key)) {
        deps.beforeSwitch?.(tab.id)
        await deps.switchTab(tab.id, MAIN_ACCOUNT_ID).catch(() => false)
      }
      accounts.remove(key)
      return accounts.view()
    },
    move: (id: unknown, by: unknown): AccountsView => {
      const key = accountId(id)
      if (key && (by === -1 || by === 1)) accounts.move(key, by)
      return accounts.view()
    },
    setOptions: (o: unknown): AccountsView => {
      if (typeof o === 'object' && o !== null) {
        const { defaultId, switchOnLimit } = o as Record<string, unknown>
        accounts.setOptions({
          ...(accountId(defaultId) ? { defaultId } : {}),
          ...(typeof switchOnLimit === 'boolean' ? { switchOnLimit } : {})
        })
      }
      return accounts.view()
    },
    login: (id: unknown): void => {
      const key = accountId(id)
      if (!key) throw new Error('Нет такой учётки')
      accounts.login(key)
    },
    loginCode: (id: unknown, code: unknown): void => {
      const key = accountId(id)
      const text = str(code, 4096)
      if (key && text) accounts.loginCode(key, text.trim())
    },
    loginCancel: (id: unknown): void => {
      const key = accountId(id)
      if (key) accounts.cancelLogin(key)
    },
    logout: async (id: unknown, confirmed?: unknown): Promise<AccountsView> => {
      const key = accountId(id)
      // «Основная» is Claude Code on this computer: logged out only when the person said so (hotfix 1.0.5).
      if (key === MAIN_ACCOUNT_ID && confirmed !== true) return accounts.view()
      if (key) await accounts.logout(key)
      return accounts.view()
    },
    setTab: async (tabId: unknown, id: unknown): Promise<'resumed' | 'fresh' | false> => {
      const tab = str(tabId)
      const key = accountId(id)
      if (!tab || !key || !accounts.has(key)) return false
      deps.beforeSwitch?.(tab)
      return deps.switchTab(tab, key)
    },
    newChat: (cwd: unknown, id: unknown): TabState | null => {
      const folder = str(cwd, 4096)
      const key = accountId(id)
      if (!folder || !key || !accounts.has(key)) return null
      return deps.newChat(folder, key)
    }
  }
}

export function registerAccountsIpc(deps: AccountsIpcDeps): void {
  const h = accountsHandlers(deps)
  ipcMain.handle(CHANNELS.accountsGet, () => h.get())
  ipcMain.handle(CHANNELS.accountsRefresh, () => h.refresh())
  ipcMain.handle(CHANNELS.accountsAdd, (_e, name: unknown, starter: unknown) => h.add(name, starter))
  ipcMain.handle(CHANNELS.accountsRename, (_e, id: unknown, name: unknown) => h.rename(id, name))
  ipcMain.handle(CHANNELS.accountsRemove, (_e, id: unknown) => h.remove(id))
  ipcMain.handle(CHANNELS.accountsMove, (_e, id: unknown, by: unknown) => h.move(id, by))
  ipcMain.handle(CHANNELS.accountsSetOptions, (_e, o: unknown) => h.setOptions(o))
  ipcMain.handle(CHANNELS.accountsLogin, (_e, id: unknown) => h.login(id))
  ipcMain.handle(CHANNELS.accountsLoginCode, (_e, id: unknown, code: unknown) => h.loginCode(id, code))
  ipcMain.handle(CHANNELS.accountsLoginCancel, (_e, id: unknown) => h.loginCancel(id))
  ipcMain.handle(CHANNELS.accountsLogout, (_e, id: unknown, confirmed: unknown) => h.logout(id, confirmed))
  ipcMain.handle(CHANNELS.accountsSetTab, (_e, tabId: unknown, id: unknown) => h.setTab(tabId, id))
  ipcMain.handle(CHANNELS.accountsNewChat, (_e, cwd: unknown, id: unknown) => h.newChat(cwd, id))
}
