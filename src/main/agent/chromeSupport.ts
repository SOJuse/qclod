import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import type { ChromeInfo } from '../../shared/types'

/**
 * «Связь с Chrome» (phone-chrome).
 *
 * In a terminal Claude Code connects Claude in Chrome by itself once its
 * «Enabled by default» is on (claudeInChromeDefaultEnabled in ~/.claude.json).
 * Started by the SDK it does not: the CLI leaves that to the host — its
 * /chrome state even says so, `at_startup: true` («a host that connects Claude
 * in Chrome itself should connect it») — and without --chrome the session has
 * no claude-in-chrome server and no browser tools at all (live check, CLI
 * 2.1.317). So Qclod passes --chrome itself, for a local chat only (the
 * browser is on this machine, not on a server), when the CLI knows the flag:
 * an older one would refuse to start over an unknown option.
 */

type Run = (file: string, args: string[]) => Promise<string>

const HELP_TIMEOUT_MS = 15_000

const runHelp: Run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: HELP_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout))
    )
  })

/** Whether a `--help` text lists the flag. */
export function helpKnowsChrome(help: string): boolean {
  return /^\s*--chrome\b/m.test(help)
}

const known = new Map<string, Promise<boolean>>()

/**
 * Whether this Claude Code takes --chrome, by its own `--help`. Asked once per
 * file (path, size and time — an update is asked again); a CLI that will not
 * answer is taken as not knowing it, so the session still starts.
 */
export function cliKnowsChrome(executablePath: string, run: Run = runHelp): Promise<boolean> {
  if (executablePath === '') return Promise.resolve(false)
  let key = executablePath
  try {
    const s = statSync(executablePath)
    key = `${executablePath}|${s.size}|${s.mtimeMs}`
  } catch {
    // Not a plain file path: asked as it is, each time.
  }
  const cached = known.get(key)
  if (cached) return cached
  // An older npm package is a cli.js, which only node can run.
  const [file, args] = /\.js$/i.test(executablePath)
    ? ['node', [executablePath, '--help']]
    : [executablePath, ['--help']]
  const asked = run(file, args).then(helpKnowsChrome, () => {
    // A failure is not remembered: the next start asks again.
    known.delete(key)
    return false
  })
  known.set(key, asked)
  return asked
}

/** For tests: forget what was asked. */
export function forgetChromeSupport(): void {
  known.clear()
}

/**
 * How a local session starts Claude in Chrome. The person's own --chrome or
 * --no-chrome in «Дополнительные флаги» wins over the setting.
 */
export async function chromeLaunch(
  setting: boolean,
  extraArgs: Record<string, string | null>,
  knows: () => Promise<boolean>
): Promise<{ launch: ChromeInfo['launch']; args: Record<string, string | null> }> {
  if ('no-chrome' in extraArgs) return { launch: 'off', args: extraArgs }
  if ('chrome' in extraArgs) return { launch: 'on', args: extraArgs }
  if (!setting) return { launch: 'off', args: extraArgs }
  if (!(await knows().catch(() => false))) return { launch: 'unsupported', args: extraArgs }
  return { launch: 'on', args: { ...extraArgs, chrome: null } }
}

/** The CLI's /chrome state (get_chrome_dialog) as the panel shows it. */
export function chromeStatus(dialog: unknown): Omit<ChromeInfo, 'launch'> | null {
  if (typeof dialog !== 'object' || dialog === null) return null
  const d = dialog as Record<string, unknown>
  const out: Omit<ChromeInfo, 'launch'> = {}
  if (typeof d['installed'] === 'boolean') out.installed = d['installed']
  if (typeof d['connected'] === 'boolean') out.connected = d['connected']
  if (d['allowed'] === false) out.blocked = 'policy'
  else if (d['subscriber'] === false) out.blocked = 'subscription'
  return out
}
