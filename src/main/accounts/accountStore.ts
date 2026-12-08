// Учётки: userData/accounts.json — список (в порядке переключения), учётка по умолчанию,
// «переключаться при лимите» и до какого времени у какой учётки исчерпан лимит.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ACCOUNT_NAME_MAX, MAIN_ACCOUNT_ID, MAIN_ACCOUNT_NAME } from '../../shared/accounts'
import { isAccountId } from './profiles'

export const ACCOUNTS_FILE = 'accounts.json'

export interface StoredAccount {
  id: string
  name: string
}

export interface AccountsFile {
  /** In switching order; «Основная» is always among them. */
  accounts: StoredAccount[]
  defaultId: string
  switchOnLimit: boolean
  /** id → ms: the limit of that account was hit and resets then. */
  limitedUntil: Record<string, number>
}

export function defaultAccountsFile(): AccountsFile {
  return {
    accounts: [{ id: MAIN_ACCOUNT_ID, name: MAIN_ACCOUNT_NAME }],
    defaultId: MAIN_ACCOUNT_ID,
    switchOnLimit: false,
    limitedUntil: {}
  }
}

/** A name as typed: trimmed, one line, at most ACCOUNT_NAME_MAX; null when nothing is left. */
export function sanitizeAccountName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ACCOUNT_NAME_MAX)
  return name === '' ? null : name
}

/** Whatever was on disk, made into a file Qclod can trust; anything odd is dropped. */
export function sanitizeAccountsFile(value: unknown): AccountsFile {
  const out = defaultAccountsFile()
  if (typeof value !== 'object' || value === null) return out
  const raw = value as Record<string, unknown>
  const seen = new Set<string>()
  const accounts: StoredAccount[] = []
  if (Array.isArray(raw['accounts'])) {
    for (const entry of raw['accounts'].slice(0, 50)) {
      if (typeof entry !== 'object' || entry === null) continue
      const { id, name } = entry as Record<string, unknown>
      if (!isAccountId(id) || seen.has(id)) continue
      seen.add(id)
      accounts.push({
        id,
        name: id === MAIN_ACCOUNT_ID ? MAIN_ACCOUNT_NAME : (sanitizeAccountName(name) ?? id)
      })
    }
  }
  if (!seen.has(MAIN_ACCOUNT_ID)) accounts.unshift({ id: MAIN_ACCOUNT_ID, name: MAIN_ACCOUNT_NAME })
  out.accounts = accounts
  const def = raw['defaultId']
  out.defaultId = typeof def === 'string' && seen.has(def) ? def : MAIN_ACCOUNT_ID
  out.switchOnLimit = raw['switchOnLimit'] === true
  const limited = raw['limitedUntil']
  if (typeof limited === 'object' && limited !== null) {
    for (const [id, at] of Object.entries(limited as Record<string, unknown>)) {
      if (accounts.some((a) => a.id === id) && typeof at === 'number' && Number.isFinite(at) && at > 0) {
        out.limitedUntil[id] = at
      }
    }
  }
  return out
}

export function loadAccounts(dir: string): AccountsFile {
  try {
    return sanitizeAccountsFile(JSON.parse(readFileSync(join(dir, ACCOUNTS_FILE), 'utf8')))
  } catch {
    return defaultAccountsFile()
  }
}

export function saveAccounts(dir: string, file: AccountsFile): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, ACCOUNTS_FILE), JSON.stringify(sanitizeAccountsFile(file), null, 2), 'utf8')
}
