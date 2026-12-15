// Учётки: список профилей Claude Code, их вход и лимиты — для окна и для чатов.
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  MAIN_ACCOUNT_ID,
  type AccountLoginProgress,
  type AccountView,
  type AccountsView
} from '../../shared/accounts'
import type { PanelData } from '../../shared/types'
import type { AccountStatus } from './accountStatus'
import { loadAccounts, sanitizeAccountName, saveAccounts, type AccountsFile } from './accountStore'
import { nextAccount, type Candidate } from './pickNext'
import { createProfile, profileDir, profileEnv } from './profiles'

/** One running `auth login`: the code from the browser goes here. */
export interface LoginRun {
  sendCode(code: string): void
  cancel(): void
}

export interface AccountServiceDeps {
  userData: string
  /** The main profile's folder and its `.claude.json`, for «Взять мои настройки и MCP». */
  mainDir: () => string
  mainConfigFile: () => string
  /** `claude auth status` with this environment (undefined — the app's own). */
  readStatus: (env: NodeJS.ProcessEnv) => Promise<AccountStatus>
  logout: (env: NodeJS.ProcessEnv) => Promise<void>
  /** `claude auth login` in a terminal with this environment. */
  startLogin: (env: NodeJS.ProcessEnv, onProgress: (p: Omit<AccountLoginProgress, 'accountId'>) => void) => LoginRun
  onChanged: (view: AccountsView) => void
  onLoginProgress: (p: AccountLoginProgress) => void
  /** Logged in under the main profile: the tabs that waited for it carry on. */
  onMainLoggedIn?: () => void
  now?: () => number
  newId?: () => string
  removeDir?: (dir: string) => void
  baseEnv?: () => NodeJS.ProcessEnv
}

/** An account that did not answer after a switch is passed over this long: the cause may have been passing. */
export const BROKEN_FOR_MS = 60 * 60_000

export class AccountService {
  private file: AccountsFile
  private readonly status = new Map<string, AccountStatus>()
  private readonly limits = new Map<string, NonNullable<AccountView['limits']>>()
  private readonly logins = new Map<string, LoginRun>()
  /** Accounts a chat moved to at a limit and got no work out of; kept in memory only. */
  private readonly broken = new Map<string, { reason: string; at: number }>()

  constructor(private readonly deps: AccountServiceDeps) {
    this.file = loadAccounts(deps.userData)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  // ------------------------------------------------------------ reading

  view(): AccountsView {
    const now = this.now()
    return {
      accounts: this.file.accounts.map((a): AccountView => {
        const s = this.status.get(a.id)
        const until = this.file.limitedUntil[a.id]
        const limits = this.limits.get(a.id)
        const problem = this.problemOf(a.id, now)
        return {
          id: a.id,
          name: a.name,
          main: a.id === MAIN_ACCOUNT_ID,
          loggedIn: s?.loggedIn ?? null,
          ...(s?.email ? { email: s.email } : {}),
          ...(s?.plan ? { plan: s.plan } : {}),
          ...(until !== undefined && until > now ? { limitedUntil: until } : {}),
          ...(limits ? { limits } : {}),
          ...(problem ? { problem } : {})
        }
      }),
      defaultId: this.file.defaultId,
      switchOnLimit: this.file.switchOnLimit
    }
  }

  has(id: string): boolean {
    return this.file.accounts.some((a) => a.id === id)
  }

  /** More than «Основная» alone: only then does the window show accounts at all. */
  get several(): boolean {
    return this.file.accounts.length > 1
  }

  nameOf(id: string | undefined): string {
    const key = id ?? MAIN_ACCOUNT_ID
    return this.file.accounts.find((a) => a.id === key)?.name ?? this.file.accounts[0]!.name
  }

  /** The account a new chat gets. */
  get defaultId(): string {
    return this.file.defaultId
  }

  get switchOnLimit(): boolean {
    return this.file.switchOnLimit
  }

  /** CLAUDE_CONFIG_DIR of the account; null for «Основная» or one that is gone. */
  configDir(id: string | undefined): string | null {
    if (!id || !this.has(id)) return null
    return profileDir(this.deps.userData, id)
  }

  /** The folder the account's CLI keeps its state in — the main one's too. */
  stateDir(id: string | undefined): string {
    return this.configDir(id) ?? this.deps.mainDir()
  }

  private envOf(id: string): NodeJS.ProcessEnv {
    const base = (this.deps.baseEnv ?? (() => process.env))()
    return (profileEnv(base, this.configDir(id)) ?? base) as NodeJS.ProcessEnv
  }

  // ------------------------------------------------------------- limits

  /** The account's limit was hit; it resets at `until` (ms). Remembered across restarts. */
  markLimited(id: string, until: number): void {
    if (!this.has(id)) return
    this.file.limitedUntil[id] = until
    this.save()
  }

  /** What a chat of the account last saw of its windows. */
  noteLimits(id: string, limits: PanelData['limits']): void {
    if (!this.has(id) || (!limits.fiveHour && !limits.sevenDay)) return
    const was = JSON.stringify(this.limits.get(id) ?? null)
    this.limits.set(id, { fiveHour: limits.fiveHour, sevenDay: limits.sevenDay })
    if (JSON.stringify(this.limits.get(id)) !== was) this.changed()
  }

  /**
   * A chat moved here at a limit and the account did not take the work (not
   * logged in after all, an error, silence): it is passed over at the next
   * limits — until a login, a turn that went through, or BROKEN_FOR_MS.
   */
  markBroken(id: string, reason: string): void {
    if (!this.has(id)) return
    this.broken.set(id, { reason, at: this.now() })
    this.changed()
  }

  /** The account answered after all. */
  clearBroken(id: string): void {
    if (this.broken.delete(id)) this.changed()
  }

  private problemOf(id: string, now: number): string | null {
    const b = this.broken.get(id)
    return b && now - b.at < BROKEN_FOR_MS ? b.reason : null
  }

  /** Where to go from `currentId` at a limit; null — nowhere, wait it out. */
  nextFor(currentId: string): string | null {
    const now = this.now()
    const list: Candidate[] = this.view().accounts.map((a) => ({
      id: a.id,
      loggedIn: a.loggedIn,
      ...(a.problem !== undefined ? { broken: true } : {}),
      ...(a.limitedUntil !== undefined ? { limitedUntil: a.limitedUntil } : {}),
      ...(a.limits ? { limits: a.limits } : {})
    }))
    return nextAccount(list, currentId, now)
  }

  // ------------------------------------------------------------ changes

  add(nameRaw: unknown, starter: boolean): AccountView {
    const name = sanitizeAccountName(nameRaw)
    if (!name) throw new Error('Назовите учётку')
    if (this.file.accounts.length >= 20) throw new Error('Учёток слишком много')
    let id = ''
    do id = (this.deps.newId ?? (() => `acc-${randomBytes(4).toString('hex')}`))()
    while (this.has(id) || id === MAIN_ACCOUNT_ID)
    const dir = profileDir(this.deps.userData, id)
    if (!dir) throw new Error('Учётку не удалось создать')
    createProfile(dir, starter ? { mainDir: this.deps.mainDir(), mainConfigFile: this.deps.mainConfigFile() } : null)
    this.file.accounts.push({ id, name })
    this.status.set(id, { loggedIn: false })
    this.save()
    return this.view().accounts.find((a) => a.id === id)!
  }

  rename(id: string, nameRaw: unknown): void {
    const name = sanitizeAccountName(nameRaw)
    const entry = this.file.accounts.find((a) => a.id === id)
    if (!entry || !name || id === MAIN_ACCOUNT_ID) return
    entry.name = name
    this.save()
  }

  /** The profile's folder goes too; the caller has moved its chats elsewhere first. */
  remove(id: string): void {
    if (id === MAIN_ACCOUNT_ID || !this.has(id)) return
    const dir = this.configDir(id)
    this.logins.get(id)?.cancel()
    this.logins.delete(id)
    this.file.accounts = this.file.accounts.filter((a) => a.id !== id)
    delete this.file.limitedUntil[id]
    if (this.file.defaultId === id) this.file.defaultId = MAIN_ACCOUNT_ID
    this.status.delete(id)
    this.limits.delete(id)
    this.broken.delete(id)
    this.save()
    // Only a profile's own folder ever goes — never the main one, whatever it is (hotfix 1.0.5).
    if (dir && dir !== this.deps.mainDir() && dirname(dir) === join(this.deps.userData, 'accounts')) {
      try {
        ;(this.deps.removeDir ?? ((d: string) => rmSync(d, { recursive: true, force: true })))(dir)
      } catch {
        // A file held open by a dying process: the folder is left, the account is gone.
      }
    }
  }

  /** One step up or down the switching order. */
  move(id: string, by: -1 | 1): void {
    const list = this.file.accounts
    const at = list.findIndex((a) => a.id === id)
    const to = at + by
    if (at < 0 || to < 0 || to >= list.length) return
    ;[list[at], list[to]] = [list[to]!, list[at]!]
    this.save()
  }

  setOptions(o: { defaultId?: unknown; switchOnLimit?: unknown }): void {
    if (typeof o.defaultId === 'string' && this.has(o.defaultId)) this.file.defaultId = o.defaultId
    if (typeof o.switchOnLimit === 'boolean') this.file.switchOnLimit = o.switchOnLimit
    this.save()
  }

  // -------------------------------------------------------------- login

  /** Asks every account (or one) whether it is logged in; the list updates as answers come. */
  async refresh(id?: string): Promise<void> {
    const ids = id ? [id] : this.file.accounts.map((a) => a.id)
    await Promise.all(
      ids.map(async (one) => {
        if (!this.has(one)) return
        const status = await this.deps.readStatus(this.envOf(one)).catch((): AccountStatus => ({ loggedIn: null }))
        if (!this.has(one)) return
        this.status.set(one, status)
      })
    )
    this.changed()
  }

  login(id: string): void {
    if (!this.has(id)) throw new Error('Нет такой учётки')
    this.logins.get(id)?.cancel()
    const run = this.deps.startLogin(this.envOf(id), (p) => {
      this.deps.onLoginProgress({ accountId: id, ...p })
      if (p.state === 'done') {
        this.logins.delete(id)
        void this.refresh(id).then(() => {
          // Logged in anew: whatever was wrong with it at the last switch is no longer known.
          if (this.status.get(id)?.loggedIn === true) this.clearBroken(id)
          if (id === MAIN_ACCOUNT_ID) this.deps.onMainLoggedIn?.()
        })
      } else if (p.state === 'failed') this.logins.delete(id)
    })
    this.logins.set(id, run)
  }

  loginCode(id: string, code: string): void {
    this.logins.get(id)?.sendCode(code)
  }

  cancelLogin(id: string): void {
    this.logins.get(id)?.cancel()
    this.logins.delete(id)
  }

  async logout(id: string): Promise<void> {
    if (!this.has(id)) return
    await this.deps.logout(this.envOf(id))
    await this.refresh(id)
  }

  dispose(): void {
    for (const run of this.logins.values()) run.cancel()
    this.logins.clear()
  }

  // ------------------------------------------------------------- inside

  private save(): void {
    try {
      saveAccounts(this.deps.userData, this.file)
    } catch (err) {
      console.warn('[accounts]', err instanceof Error ? err.message : String(err))
    }
    this.changed()
  }

  private changed(): void {
    this.deps.onChanged(this.view())
  }
}
