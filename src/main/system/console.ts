import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { quoteArg } from '../setup/install'
import { withProxyEnv } from '../vpn/proxyEnv'

/** One word for a POSIX shell: single quotes, an inner quote written as quote, backslash, quote, quote. */
export function shq(value: string): string {
  return "'" + value.split("'").join("'\\''") + "'"
}

/**
 * The text of a `.command` file, which Terminal runs when opened. The file deletes
 * itself first: it is a temporary, and the line that follows may run for hours.
 */
export function macCommandFile(lines: string[]): string {
  return ['#!/bin/zsh', 'rm -f -- "$0"', ...lines, ''].join('\n')
}

const PROXY_NAMES = ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy']

/**
 * Защита аккаунта: a Terminal window does not inherit Qclod's env, so the
 * VPN's variables (proxy, zone, quiet) are set in the script itself, after
 * clearing whatever proxy the person's shell had.
 */
export function macEnvLines(net: Record<string, string> | null): string[] {
  if (!net) return []
  const names = Object.keys(net).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
  return [`unset ${PROXY_NAMES.join(' ')}`, ...names.map((k) => `export ${k}=${shq(net[k]!)}`)]
}

/** The lines that start the agent interactively, in a folder (a Mac terminal). */
export function macAgentLines(agent: string, cwd: string): string[] {
  const program = /\.js$/i.test(agent) ? `node ${shq(agent)}` : shq(agent)
  return [`cd ${shq(cwd)} || exit 1`, `exec ${program}`]
}

/**
 * Opens Terminal on a script: written to `<tmp>/qclod-<random>.command` (0700, a
 * name nobody can guess and no one else can write to) and handed to `open -a Terminal`.
 */
export function openInMacTerminal(script: string, spawnFn: ConsoleSpawn = spawn, dir: string = tmpdir()): void {
  const file = join(dir, `qclod-${randomBytes(8).toString('hex')}.command`)
  writeFileSync(file, script, { mode: 0o700, flag: 'wx' })
  const child = spawnFn('open', ['-a', 'Terminal', file], { detached: true, windowsHide: true, stdio: 'ignore' })
  child.on('error', (e) => console.warn('[terminal]', e.message))
  child.unref()
}

/** The environment variable that carries the agent's command line to the inner cmd. */
const AGENT_LINE_VAR = 'QCLOD_AGENT_LINE'

export type ConsoleSpawn = (
  file: string,
  args: string[],
  opts: {
    cwd?: string
    detached: boolean
    windowsHide: boolean
    windowsVerbatimArguments?: boolean
    env?: NodeJS.ProcessEnv
    stdio?: 'ignore'
  }
) => { on(event: 'error', fn: (e: Error) => void): unknown; unref(): void }

/** The line typed into the terminal: the agent itself, interactive. */
export function agentCommandLine(agent: string): string {
  return /\.js$/i.test(agent) ? `node ${quoteArg(agent)}` : quoteArg(agent)
}

/**
 * Opens Claude Code in a console window of its own, in the tab's folder — for
 * the commands that exist only in the terminal (/chrome, /config, /login…).
 * The line travels the same way as the login window's (auth.ts): through an
 * environment variable, so only the inner cmd ever parses the path.
 */
export function openAgentTerminal(
  agent: string,
  cwd: string,
  spawnFn: ConsoleSpawn = spawn,
  platform: NodeJS.Platform = process.platform,
  /** Защита аккаунта: the VPN's env for the agent (vpnService.claudeEnv); null — none. */
  net: Record<string, string> | null = null
): void {
  if (platform === 'darwin') {
    openInMacTerminal(macCommandFile([...macEnvLines(net), ...macAgentLines(agent, cwd)]), spawnFn)
    return
  }
  const child = spawnFn(
    'cmd.exe',
    ['/d', '/v:off', '/c', 'start', '""', 'cmd.exe', '/d', '/v:off', '/s', '/k', `^"%${AGENT_LINE_VAR}^%^"`],
    {
      cwd,
      detached: true,
      windowsHide: false,
      windowsVerbatimArguments: true,
      env: { ...(withProxyEnv(process.env, net) ?? process.env), [AGENT_LINE_VAR]: agentCommandLine(agent) }
    }
  )
  child.on('error', (e) => console.warn('[terminal]', e.message))
  child.unref()
}

/**
 * Presses Win+H: Windows' own voice typing, which writes into whatever field
 * has the focus — the input line, which the window focused just before.
 * Chromium's speech API needs a Google key Electron does not ship, and the
 * Windows panel already knows Russian, punctuation and the user's microphone.
 */
const VOICE_SCRIPT = `
Add-Type -Namespace Qclod -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'
[Qclod.Keys]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero)
[Qclod.Keys]::keybd_event(0x48, 0, 0, [UIntPtr]::Zero)
[Qclod.Keys]::keybd_event(0x48, 0, 2, [UIntPtr]::Zero)
[Qclod.Keys]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero)
`

/** PowerShell's -EncodedCommand: UTF-16LE in base64, so nothing in it is ever quoted. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export function startVoiceTyping(spawnFn: ConsoleSpawn = spawn): void {
  const child = spawnFn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(VOICE_SCRIPT)],
    { detached: false, windowsHide: true, stdio: 'ignore' }
  )
  child.on('error', (e) => console.warn('[voice]', e.message))
  child.unref()
}
