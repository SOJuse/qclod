// Учётки: `claude auth status --json` под профилем — вошли ли, почта и план.
import { execFile } from 'node:child_process'
import { AUTH_STATUS_TIMEOUT_MS } from '../setup/auth'

export interface AccountStatus {
  loggedIn: boolean | null
  email?: string
  plan?: string
}

export type ExecWithEnv = (
  file: string,
  args: string[],
  opts: { timeout: number; windowsHide: true; env: NodeJS.ProcessEnv }
) => Promise<{ stdout: string; code: number | null }>

const execAnyCode: ExecWithEnv = (file, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(file, args, opts, (error, stdout) => {
      if (error && typeof error.code !== 'number') {
        reject(new Error(`auth status did not run: ${String(error.code ?? 'error')}`))
        return
      }
      resolve({ stdout: String(stdout), code: error ? (error.code as number) : 0 })
    })
  })

function short(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= 200 ? value : undefined
}

/**
 * `loggedIn`, and — unlike the setup screen's check — the email and the plan:
 * the accounts list is where the owner tells their accounts apart. Nothing
 * else of the answer is kept.
 */
export function parseAccountStatus(stdout: string): AccountStatus {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return { loggedIn: null }
  }
  if (typeof parsed !== 'object' || parsed === null) return { loggedIn: null }
  const raw = parsed as Record<string, unknown>
  if (typeof raw['loggedIn'] !== 'boolean') return { loggedIn: null }
  if (!raw['loggedIn']) return { loggedIn: false }
  const email = short(raw['email'])
  const plan = short(raw['subscriptionType'])
  return { loggedIn: true, ...(email ? { email } : {}), ...(plan ? { plan } : {}) }
}

/** An older npm package is a cli.js, which only node can run. */
export function agentCommand(agent: string, args: string[]): [string, string[]] {
  return /\.js$/i.test(agent) ? ['node', [agent, ...args]] : [agent, args]
}

/** Never throws: whatever went wrong reads as «не удалось узнать». */
export async function readAccountStatus(
  agent: string,
  env: NodeJS.ProcessEnv,
  exec: ExecWithEnv = execAnyCode
): Promise<AccountStatus> {
  const [file, args] = agentCommand(agent, ['auth', 'status', '--json'])
  try {
    const { stdout } = await exec(file, args, { timeout: AUTH_STATUS_TIMEOUT_MS, windowsHide: true, env })
    return parseAccountStatus(stdout)
  } catch {
    return { loggedIn: null }
  }
}

/** `claude auth logout` under the profile. Rejects when it could not run. */
export async function runLogout(agent: string, env: NodeJS.ProcessEnv, exec: ExecWithEnv = execAnyCode): Promise<void> {
  const [file, args] = agentCommand(agent, ['auth', 'logout'])
  await exec(file, args, { timeout: AUTH_STATUS_TIMEOUT_MS, windowsHide: true, env })
}
