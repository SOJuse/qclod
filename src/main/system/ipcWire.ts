/**
 * Hotfix 1.0.5: every message main sends the window goes through `toWire`
 * (shared/wire.ts), and the last one is left where a crash dump can show it.
 *
 * Patched once, before any handler is registered: `ipcMain.handle` answers and
 * every `webContents.send` / `sendToFrame` (which `event.reply` uses). A
 * payload that was not plain data, or a very large one, is written to the
 * error log — with the channel — so the next time a window message is the
 * trouble, the log says which.
 *
 * Crash dumps are kept locally (`crashReporter`, nothing uploaded); the dump
 * carries the last channel in its annotations. A dump left by the previous
 * run is noted in the error log at start.
 */
import { existsSync, readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { toWire, type WireStats } from '../../shared/wire'
import type { ErrorEntry } from './errorLog'

/** Above this a payload is worth a line in the log (it is still sent). */
export const LARGE_PAYLOAD_BYTES = 16 * 1024 * 1024

export interface IpcWireDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ipcMain: { handle: (channel: string, listener: (...args: any[]) => any) => void }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: { on: (event: any, cb: (e: unknown, contents: SendTarget) => void) => unknown }
  crashReporter?: {
    start: (o: { uploadToServer: boolean; compress?: boolean; submitURL?: string }) => void
    addExtraParameter: (key: string, value: string) => void
  }
  log: (e: ErrorEntry) => void
}

export interface SendTarget {
  send: (channel: string, ...args: unknown[]) => void
  sendToFrame?: (frameId: number | [number, number], channel: string, ...args: unknown[]) => void
}

/** The payload made plain; what was not plain, or was huge, goes to the log once per channel and kind. */
export function wireFor(channel: string, value: unknown, log: (e: ErrorEntry) => void, told: Set<string>): unknown {
  const issues: string[] = []
  const stats: WireStats = { bytes: 0 }
  const out = toWire(value, { onIssue: (path, what) => void (issues.length < 5 && issues.push(`${path}: ${what}`)) }, stats)
  const note = (kind: string, message: string): void => {
    const key = `${channel}|${kind}`
    if (told.has(key)) return
    told.add(key)
    log({ source: 'main', scope: 'ipc', message, at: Date.now() })
  }
  if (issues.length > 0) note('issues', `IPC ${channel}: не простые данные — ${issues.join('; ')}`)
  if (stats.bytes > LARGE_PAYLOAD_BYTES) note('large', `IPC ${channel}: большое сообщение, ~${Math.round(stats.bytes / 1048576)} МБ`)
  return out
}

export function installIpcWire(deps: IpcWireDeps): { last: () => string } {
  const told = new Set<string>()
  let last = ''
  const mark = (dir: 'send' | 'handle', channel: string): void => {
    last = `${dir}:${channel}`
    try {
      deps.crashReporter?.addExtraParameter('lastIpc', last)
    } catch {
      // A breadcrumb is not worth an error of its own.
    }
  }

  const handle = deps.ipcMain.handle.bind(deps.ipcMain)
  deps.ipcMain.handle = (channel, listener) =>
    handle(channel, (async (...args: unknown[]) => {
      // The handler runs as a microtask, not in the stack Electron calls it from.
      // In that stack every `webContents.send` runs the waiting microtasks after
      // it has copied its payload and before it sends it: a handler that starts
      // async work and then tells the window something (the chat's new title after
      // the message went to the agent) had that message arrive after everything
      // the work said meanwhile — a stale tab state on top of the fresh one.
      // Microtasks do not nest, so inside one the sends go out in the order made.
      await null
      const result = await (listener as (...a: unknown[]) => unknown)(...args)
      mark('handle', channel)
      return wireFor(channel, result, deps.log, told)
    }))

  deps.app.on('web-contents-created', (_e, contents) => {
    const send = contents.send.bind(contents)
    contents.send = (channel: string, ...args: unknown[]) => {
      mark('send', channel)
      send(channel, ...args.map((a) => wireFor(channel, a, deps.log, told)))
    }
    const toFrame = contents.sendToFrame?.bind(contents)
    if (toFrame) {
      contents.sendToFrame = (frameId, channel, ...args) => {
        mark('send', channel)
        toFrame(frameId, channel, ...args.map((a) => wireFor(channel, a, deps.log, told)))
      }
    }
  })
  return { last: () => last }
}

/**
 * Local crash dumps, nothing uploaded. A dump newer than the last run's mark
 * goes into the error log, so «Qclod закрылся» leaves a line to start from.
 */
export function startLocalCrashDumps(
  reporter: NonNullable<IpcWireDeps['crashReporter']>,
  dumpsDir: string,
  markFile: string,
  log: (e: ErrorEntry) => void
): void {
  try {
    reporter.start({ uploadToServer: false, compress: true })
  } catch (err) {
    log({ source: 'main', scope: 'crash', message: `crashReporter: ${String(err)}`, at: Date.now() })
    return
  }
  try {
    const since = existsSync(markFile) ? Number(readFileSync(markFile, 'utf8')) || 0 : 0
    const fresh = listDumps(dumpsDir).filter((d) => d.mtime > since)
    for (const d of fresh.slice(-3)) {
      log({ source: 'main', scope: 'crash', message: `Прошлый запуск упал: дамп ${d.path}`, at: Date.now() })
    }
    writeFileSync(markFile, String(Date.now()), 'utf8')
  } catch {
    // The log line is a courtesy; the dumps are there either way.
  }
}

function listDumps(dir: string): Array<{ path: string; mtime: number }> {
  const out: Array<{ path: string; mtime: number }> = []
  const walk = (d: string, depth: number): void => {
    if (depth > 3) return
    let names: string[]
    try {
      names = readdirSync(d)
    } catch {
      return
    }
    for (const name of names) {
      const path = join(d, name)
      try {
        const st = statSync(path)
        if (st.isDirectory()) walk(path, depth + 1)
        else if (/\.dmp$/i.test(name)) out.push({ path, mtime: st.mtimeMs })
      } catch {
        // Gone meanwhile.
      }
    }
  }
  walk(dir, 0)
  return out.sort((a, b) => a.mtime - b.mtime)
}
