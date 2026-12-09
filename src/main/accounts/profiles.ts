// Учётки: где лежит профиль Claude Code, с каким окружением его запускать,
// как перенести в него разговор. Только node:fs — тестируется без Electron.
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { MAIN_ACCOUNT_ID } from '../../shared/accounts'
import { findTranscript } from '../agent/transcript'

/** An account id as Qclod made it: a short name of letters, digits and dashes — a folder name, never a path. */
export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(value)
}

/**
 * The account's CLAUDE_CONFIG_DIR: `<userData>/accounts/<id>`. Null for
 * «Основная» — its process gets no variable and uses ~/.claude (or whatever
 * CLAUDE_CONFIG_DIR Qclod itself was started with).
 */
export function profileDir(userData: string, accountId: string | undefined): string | null {
  if (!accountId || accountId === MAIN_ACCOUNT_ID || !isAccountId(accountId)) return null
  return join(userData, 'accounts', accountId)
}

/**
 * The environment of a Claude Code process under that profile: the base with
 * CLAUDE_CONFIG_DIR over it. Null profile — the base as it is (undefined when
 * there was none: the SDK passes the app's own).
 */
export function profileEnv(
  base: Record<string, string | undefined> | undefined,
  configDir: string | null | undefined
): Record<string, string | undefined> | undefined {
  if (!configDir) return base
  // The keychain entry (macOS) follows CLAUDE_CONFIG_DIR unless this says otherwise:
  // a stray override would send the profile to another account's login.
  const { CLAUDE_SECURESTORAGE_CONFIG_DIR: _ignored, ...rest } = base ?? process.env
  return { ...rest, CLAUDE_CONFIG_DIR: configDir }
}

export type CopyResult = { ok: true; path: string } | { ok: false; reason: string }

/**
 * The conversation's transcript, and its subagents' folder
 * (`<projects>/<folder>/<sessionId>/`), copied from one profile to another, into
 * the same project folder name — the CLI derives it from the cwd the same way
 * under any profile. A copy that is already there is replaced: the source is
 * where the chat ran last. The source is only read.
 */
export function copyConversation(sessionId: string, cwd: string, fromDir: string, toDir: string): CopyResult {
  if (fromDir === toDir) return { ok: true, path: '' }
  const source = findTranscript(sessionId, cwd, fromDir)
  if (!source) return { ok: false, reason: 'файл разговора не найден' }
  try {
    const folder = basename(dirname(source))
    const target = join(toDir, 'projects', folder)
    mkdirSync(target, { recursive: true })
    const file = join(target, basename(source))
    cpSync(source, file, { force: true })
    const sub = join(dirname(source), sessionId)
    if (isDir(sub)) cpSync(sub, join(target, sessionId), { recursive: true, force: true })
    return { ok: true, path: file }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * A new profile's folder. With `starter`, a copy of the owner's settings.json
 * and CLAUDE.md from the main profile, and the MCP servers of ~/.claude.json
 * (user scope) into the profile's own `.claude.json`. Only copies: the owner's
 * files are read and never written.
 */
export function createProfile(
  dir: string,
  starter: { mainDir: string; mainConfigFile: string } | null
): void {
  mkdirSync(dir, { recursive: true })
  if (!starter) return
  for (const name of ['settings.json', 'CLAUDE.md']) {
    const from = join(starter.mainDir, name)
    try {
      if (!existsSync(from) || !statSync(from).isFile()) continue
      if (name === 'settings.json') {
        const own = profileSettings(readFileSync(from, 'utf8'))
        if (own !== null) writeFileSync(join(dir, name), own, 'utf8')
      } else cpSync(from, join(dir, name))
    } catch {
      // One file that would not copy costs that file, not the account.
    }
  }
  const mcp = readMcpServers(starter.mainConfigFile)
  if (mcp) {
    try {
      writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers: mcp }, null, 2), 'utf8')
    } catch {
      // As above.
    }
  }
}

/**
 * The owner's settings.json for a new profile — without what decides how
 * Claude Code logs in (hotfix 1.0.5): an apiKeyHelper or a key in `env` would
 * make the account's chats run on the owner's API key instead of the
 * account's own claude.ai login, and a CLAUDE_CONFIG_DIR would point it away
 * from its folder. Null when the file is not JSON: nothing is copied then.
 */
export function profileSettings(text: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const settings = { ...(parsed as Record<string, unknown>) }
  let changed = 'apiKeyHelper' in settings
  delete settings['apiKeyHelper']
  const env = settings['env']
  if (typeof env === 'object' && env !== null && !Array.isArray(env)) {
    const kept = { ...(env as Record<string, unknown>) }
    for (const key of LOGIN_ENV) {
      if (key in kept) changed = true
      delete kept[key]
    }
    settings['env'] = kept
  }
  // Nothing to take out: the owner's file as it is.
  return changed ? JSON.stringify(settings, null, 2) : text
}

/** The variables that choose Claude Code's login or its folder. */
export const LOGIN_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR'
] as const

/** The user-scope MCP servers of a `.claude.json`; null when there are none or it cannot be read. */
function readMcpServers(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    const servers = (parsed as Record<string, unknown>)['mcpServers']
    if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) return null
    return Object.keys(servers).length > 0 ? (servers as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Where the main profile's `.claude.json` is: inside CLAUDE_CONFIG_DIR when
 * that is set, else next to ~/.claude in the home folder.
 */
export function mainConfigFile(env: NodeJS.ProcessEnv, home: string): string {
  const dir = env['CLAUDE_CONFIG_DIR']
  return dir ? join(dir, '.claude.json') : join(home, '.claude.json')
}
