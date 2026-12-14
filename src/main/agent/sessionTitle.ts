import { appendFile } from 'node:fs/promises'
import { importEsm } from '../esm'
import { findTranscript } from './transcript'

/** The SDK's own rename, as this module needs it. */
export type SdkRename = (sessionId: string, title: string, options: { dir: string }) => Promise<void>

export interface SessionTitleOptions {
  /** `renameSession` of the Agent SDK: it writes under the main profile. */
  sdkRename: SdkRename
  /** One line added to a record's end; the real one is fs.appendFile. */
  append?: (file: string, line: string) => Promise<void>
}

/**
 * Writes a conversation's title into its own record, where the CLI and the
 * SDK's `listSessions` read it back (`customTitle`).
 *
 * Under the main profile this is the SDK's `renameSession`. The SDK knows no
 * other profile (учётки): there the same `custom-title` line it would write is
 * added to the record found under that profile's folder. Rejects when there
 * is no record to write to.
 */
export function sessionRenamer(
  options: SessionTitleOptions
): (sessionId: string, title: string, cwd: string, configDir?: string) => Promise<void> {
  const append = options.append ?? ((file, line) => appendFile(file, line, 'utf8'))
  return async (sessionId, title, cwd, configDir) => {
    const clean = title.trim()
    if (clean === '') throw new Error('пустое название')
    if (!configDir) return options.sdkRename(sessionId, clean, { dir: cwd })
    const file = findTranscript(sessionId, cwd, configDir)
    if (!file) throw new Error('запись разговора не найдена')
    await append(file, `${JSON.stringify({ type: 'custom-title', customTitle: clean, sessionId })}\n`)
  }
}

/** The real one, over the SDK's session files. */
export function createSessionRenamer(): ReturnType<typeof sessionRenamer> {
  return sessionRenamer({
    sdkRename: async (sessionId, title, options) => {
      const sdk = await importEsm<typeof import('@anthropic-ai/claude-agent-sdk')>('@anthropic-ai/claude-agent-sdk')
      await sdk.renameSession(sessionId, title, options)
    }
  })
}
