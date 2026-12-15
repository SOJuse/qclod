import { artifactOutcome, artifactView, type ArtifactView } from './artifactView'
import { bytes, lines, plural, seconds } from './format'
import type { RibbonItem } from './types'

/**
 * What a tool card shows when opened, decided from the call's input, its
 * structured output (the SDK's tool_use_result) and its text.
 *
 * Pure, like the rest of shared/: the window only draws what comes out of
 * here. Output shapes are those of sdk-tools.d.ts; a field that is missing —
 * an old stored ribbon, a version that renamed something — gives a plainer
 * view, never an error.
 */

export type ToolCardItem = Extract<RibbonItem, { kind: 'tool' | 'toolError' }>

/** `lines` carry a one-character prefix: ' ' context, '+' added, '-' removed. */
export interface DiffHunk {
  oldStart: number
  newStart: number
  lines: string[]
}

export type ToolView =
  | {
      type: 'command'
      command: string
      description: string
      stdout: string
      stderr: string
      interrupted: boolean
      backgroundTaskId?: string
      note?: string
    }
  | {
      type: 'edit'
      path: string
      hunks: DiffHunk[]
      added: number
      removed: number
      /** False when the hunks are built from the call's input: their line numbers are not the file's. */
      exact: boolean
      /** The highlighter's language when the path does not say it (a notebook cell). */
      language?: string
      /** What was changed, in a few words: a notebook's cell and how. */
      note?: string
    }
  | {
      type: 'write'
      path: string
      created: boolean
      size: number
      head: string[]
      totalLines: number
      hunks: DiffHunk[]
      added: number
      removed: number
    }
  | {
      type: 'read'
      path: string
      startLine: number
      numLines: number
      totalLines: number
      preview: string[]
      /** A file that is not text: there are no lines to count or preview. */
      media?: { kind: 'image' | 'pdf' | 'notebook' | 'parts'; size?: number; width?: number; height?: number; count?: number }
    }
  | {
      type: 'search'
      pattern: string
      where: string
      files: string[]
      content: string
      count: number
      unit: 'files' | 'matches' | 'lines' | 'entries' | 'tools'
      /** The tool itself cut the list short. */
      truncated?: true
    }
  | {
      type: 'web'
      url?: string
      query?: string
      status?: string
      results: Array<{ title: string; url: string; snippet?: string }>
      text: string
    }
  | {
      type: 'mcp'
      server: string
      tool: string
      args: Array<{ key: string; value: string }>
      result: string
    }
  /** 1.1.0: the `Artifact` tool — the published page (or the list of them) and its address (artifactView.ts). */
  | ArtifactView
  /** `label` names the text block (default «Результат»); `hideArgs` — the text is the input itself. */
  | { type: 'generic'; text: string; label?: string; hideArgs?: true }

/** How many lines of a file a card previews. */
const PREVIEW_LINES = 12
/** How many first lines of a written file a card shows. */
const WRITE_HEAD_LINES = 20
/** A call shorter than this prints no time: «0,0 с» reads as noise. */
const MIN_PRINTED_MS = 100

type Obj = Record<string, unknown>

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function splitLines(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

function resultText(item: ToolCardItem): string {
  return item.kind === 'tool' ? item.detail : item.error
}

/**
 * Counts the ribbon took before it clipped the output (see clipOutput in
 * ribbon.ts); what is left in the output may be only the start of the file.
 */
function countsOf(output: unknown): Partial<Record<'added' | 'removed' | 'size' | 'totalLines', number>> {
  const counts = isObject(output) ? output['_counts'] : undefined
  if (!isObject(counts)) return {}
  const pick = (key: string): number | undefined => num(counts[key])
  const found: Partial<Record<'added' | 'removed' | 'size' | 'totalLines', number>> = {}
  for (const key of ['added', 'removed', 'size', 'totalLines'] as const) {
    const value = pick(key)
    if (value !== undefined) found[key] = value
  }
  return found
}

function countChanges(hunks: DiffHunk[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

function patchOf(output: unknown): DiffHunk[] | null {
  if (!isObject(output) || !Array.isArray(output['structuredPatch'])) return null
  return output['structuredPatch'].filter(isObject).map((h) => ({
    oldStart: num(h['oldStart']) ?? 1,
    newStart: num(h['newStart']) ?? 1,
    lines: strings(h['lines'])
  }))
}

/** The old record has no patch: the edit is shown whole, old text out and new text in. */
function wholeEdit(oldText: string, newText: string): DiffHunk {
  return {
    oldStart: 1,
    newStart: 1,
    lines: [
      ...splitLines(oldText).map((l) => `-${l}`),
      ...splitLines(newText).map((l) => `+${l}`)
    ]
  }
}

function commandView(input: Obj, output: unknown, fallback: string, failed: boolean): ToolView {
  const out = isObject(output) ? output : null
  const view: Extract<ToolView, { type: 'command' }> = {
    type: 'command',
    command: str(input['command']),
    description: str(input['description']),
    // Without an output the result text is all there is: an old record's
    // output, or a failure's error, which the card already shows on top.
    stdout: out ? str(out['stdout']) : failed ? '' : fallback,
    stderr: out ? str(out['stderr']) : '',
    interrupted: out?.['interrupted'] === true
  }
  const taskId = out ? str(out['backgroundTaskId']) : ''
  if (taskId) view.backgroundTaskId = taskId
  const note = out ? str(out['returnCodeInterpretation']) : ''
  if (note) view.note = note
  return view
}

function editView(input: Obj, output: unknown): ToolView {
  const patch = patchOf(output)
  // MultiEdit carries its changes as a list; without a patch each is a hunk of its own.
  const edits = 'edits' in input ? (Array.isArray(input['edits']) ? input['edits'].filter(isObject) : []) : [input]
  const hunks =
    patch ??
    edits.map((e) => wholeEdit(str(e['old_string']), str(e['new_string']))).filter((h) => h.lines.length > 0 || !('edits' in input))
  const path = (isObject(output) ? str(output['filePath']) : '') || str(input['file_path'])
  const counts = countsOf(output)
  const own = countChanges(hunks)
  return {
    type: 'edit',
    path,
    hunks,
    added: counts.added ?? own.added,
    removed: counts.removed ?? own.removed,
    exact: patch !== null
  }
}

const NOTEBOOK_MODE: Record<string, string> = { replace: 'замена', insert: 'вставка', delete: 'удаление' }

/** A notebook cell's change: its old source out, its new source in (NotebookEditOutput). */
function notebookView(input: Obj, output: unknown): ToolView {
  const out = isObject(output) ? output : {}
  const mode = str(out['edit_mode']) || str(input['edit_mode']) || 'replace'
  const oldText = mode === 'insert' ? '' : str(out['old_source'])
  const newText = mode === 'delete' ? '' : str(out['new_source']) || str(input['new_source'])
  const hunk = wholeEdit(oldText, newText)
  const cell = str(out['cell_id']) || str(input['cell_id'])
  const language = str(out['language']) || ((str(out['cell_type']) || str(input['cell_type'])) === 'markdown' ? 'markdown' : '')
  const how = Object.hasOwn(NOTEBOOK_MODE, mode) ? NOTEBOOK_MODE[mode]! : mode
  return {
    type: 'edit',
    path: str(out['notebook_path']) || str(input['notebook_path']),
    hunks: hunk.lines.length > 0 ? [hunk] : [],
    ...countChanges([hunk]),
    exact: false,
    ...(language ? { language } : {}),
    note: mode === 'insert' ? (cell ? `новая ячейка после ${cell}` : 'новая ячейка') : cell ? `ячейка ${cell} · ${how}` : how
  }
}

function writeView(input: Obj, output: unknown): ToolView {
  const out = isObject(output) ? output : null
  const content = (out ? str(out['content']) : '') || str(input['content'])
  const all = splitLines(content)
  const counts = countsOf(output)
  const totalLines = counts.totalLines ?? all.length
  const created = out?.['type'] === 'create'
  let hunks = patchOf(output)
  let { added, removed } = hunks ? countChanges(hunks) : { added: 0, removed: 0 }
  if (created) {
    // A new file has no patch to count: everything in it is added.
    added = totalLines
    removed = 0
  } else if (!hunks) {
    hunks = [{ oldStart: 1, newStart: 1, lines: all.map((l) => `+${l}`) }]
    ;({ added, removed } = countChanges(hunks))
  }
  return {
    type: 'write',
    path: (out ? str(out['filePath']) : '') || str(input['file_path']),
    created,
    size: counts.size ?? content.length,
    head: all.slice(0, WRITE_HEAD_LINES),
    totalLines,
    hunks: hunks ?? [],
    added: counts.added ?? added,
    removed: counts.removed ?? removed
  }
}

type Media = NonNullable<Extract<ToolView, { type: 'read' }>['media']>

/** FileReadOutput's other kinds: a picture, a PDF (whole or in pages), a notebook. */
function mediaOf(output: Obj, file: Obj): Media | undefined {
  const size = num(file['originalSize'])
  const sized = size !== undefined ? { size } : {}
  switch (output['type']) {
    case 'image': {
      const d = isObject(file['dimensions']) ? file['dimensions'] : {}
      const width = num(d['originalWidth']) ?? num(d['displayWidth'])
      const height = num(d['originalHeight']) ?? num(d['displayHeight'])
      return { kind: 'image', ...sized, ...(width !== undefined && height !== undefined ? { width, height } : {}) }
    }
    case 'pdf':
      return { kind: 'pdf', ...sized }
    case 'notebook':
      return { kind: 'notebook', count: Array.isArray(file['cells']) ? file['cells'].length : 0 }
    case 'parts':
      return { kind: 'parts', ...sized, count: num(file['count']) ?? 0 }
    default:
      return undefined
  }
}

function readView(input: Obj, output: Obj): ToolView {
  const file = isObject(output['file']) ? output['file'] : {}
  const content = str(file['content'])
  const numLines = num(file['numLines']) ?? splitLines(content).length
  const media = mediaOf(output, file)
  return {
    type: 'read',
    path: str(file['filePath']) || str(input['file_path']),
    startLine: num(file['startLine']) ?? 1,
    numLines,
    totalLines: num(file['totalLines']) ?? numLines,
    preview: splitLines(content).slice(0, PREVIEW_LINES),
    ...(media ? { media } : {})
  }
}

/**
 * LS answers with a tree as text («- dir/» with its entries indented under
 * it); the paths are put back together so each is a line that can be opened.
 * Null when the text is no such tree.
 */
function listView(input: Obj, text: string): ToolView | null {
  const files: string[] = []
  /** The folder open at each depth, by its indentation. */
  const stack: Array<{ indent: number; path: string }> = []
  let rootSeen = false
  for (const line of text.split('\n')) {
    const m = /^(\s*)- (.+)$/.exec(line.replace(/\r$/, ''))
    if (!m) continue
    const indent = m[1]!.length
    const name = m[2]!
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop()
    const path = (stack.length > 0 ? stack[stack.length - 1]!.path : '') + name
    const isDir = /[\\/]$/.test(name)
    if (isDir) stack.push({ indent, path })
    // The root is where it looked, not something it found.
    if (isDir && !rootSeen && files.length === 0 && stack.length === 1) {
      rootSeen = true
      continue
    }
    files.push(path)
  }
  if (files.length === 0) return null
  return { type: 'search', pattern: '', where: str(input['path']), files, content: '', count: files.length, unit: 'entries' }
}

function searchView(name: string, input: Obj, output: Obj): ToolView {
  const files = strings(output['filenames'])
  const base = {
    type: 'search' as const,
    pattern: str(input['pattern']),
    where: str(input['path']) || str(input['glob']),
    files,
    content: str(output['content'])
  }
  // Glob says so itself; Grep names the limit it cut at.
  if (output['truncated'] === true || (num(output['appliedLimit']) ?? 0) > 0) Object.assign(base, { truncated: true })
  const numFiles = num(output['numFiles']) ?? files.length
  if (name === 'ToolSearch') {
    const matches = strings(output['matches'])
    return { ...base, pattern: str(input['query']) || str(output['query']), content: matches.join('\n'), count: matches.length, unit: 'tools' }
  }
  if (name === 'Grep') {
    const numMatches = num(output['numMatches'])
    if (numMatches !== undefined) return { ...base, count: numMatches, unit: 'matches' }
    const numLines = num(output['numLines'])
    if (numLines !== undefined) return { ...base, count: numLines, unit: 'lines' }
  }
  return { ...base, count: numFiles, unit: 'files' }
}

function webView(name: string, input: Obj, output: Obj): ToolView {
  if (name === 'WebFetch') {
    const code = num(output['code'])
    return {
      type: 'web',
      url: str(output['url']) || str(input['url']),
      ...(code !== undefined ? { status: String(code) } : {}),
      results: [],
      text: str(output['result'])
    }
  }
  const results: Array<{ title: string; url: string; snippet?: string }> = []
  const texts: string[] = []
  for (const entry of Array.isArray(output['results']) ? output['results'] : []) {
    if (typeof entry === 'string') {
      texts.push(entry)
    } else if (isObject(entry)) {
      for (const hit of Array.isArray(entry['content']) ? entry['content'] : []) {
        if (!isObject(hit)) continue
        const snippet = str(hit['snippet'])
        results.push({ title: str(hit['title']), url: str(hit['url']), ...(snippet ? { snippet } : {}) })
      }
    }
  }
  return {
    type: 'web',
    query: str(output['query']) || str(input['query']),
    results,
    text: texts.join('\n')
  }
}

function mcpView(item: ToolCardItem, input: Obj): ToolView {
  const [, server = '', ...rest] = item.name.split('__')
  return {
    type: 'mcp',
    server,
    tool: rest.join('__'),
    args: Object.entries(input).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
    })),
    result: resultText(item)
  }
}

/** The opened card of a tool call. */
export function toolView(card: ToolCardItem): ToolView {
  // A card patched from another kind may come without a name: it reads as no tool, not as a crash.
  const item: ToolCardItem = typeof card.name === 'string' ? card : { ...card, name: '' }
  const input = item.input ?? {}
  const output = item.output
  const failed = item.kind === 'toolError'

  if (item.name.startsWith('mcp__')) return mcpView(item, input)

  switch (item.name) {
    case 'Bash':
    case 'PowerShell':
      if (isObject(output) || typeof input['command'] === 'string') {
        return commandView(input, output, resultText(item), failed)
      }
      break
    // A watch on a command: it goes to the background at once (MonitorOutput).
    case 'Monitor':
      if (typeof input['command'] === 'string') {
        const view = commandView(input, isObject(output) ? output : {}, '', failed)
        const taskId = isObject(output) ? str(output['taskId']) : ''
        return view.type === 'command' && taskId ? { ...view, backgroundTaskId: taskId } : view
      }
      break
    // A failed edit has no output: showing the input as a diff would show a
    // change that never happened.
    case 'Edit':
    case 'MultiEdit':
      if (failed && !isObject(output)) break
      return editView(input, output)
    case 'NotebookEdit':
      if (failed) break
      return notebookView(input, output)
    case 'Write':
      if (failed && !isObject(output)) break
      return writeView(input, output)
    case 'Read':
      if (isObject(output)) return readView(input, output)
      break
    case 'Grep':
    case 'Glob':
      if (isObject(output)) return searchView(item.name, input, output)
      break
    case 'ToolSearch':
      if (isObject(output) && Array.isArray(output['matches'])) return searchView(item.name, input, output)
      break
    case 'LS': {
      const list = failed ? null : listView(input, resultText(item))
      if (list) return list
      break
    }
    // The plan is the call: read as text, not as a cell of the argument table.
    case 'ExitPlanMode': {
      const plan = (isObject(output) ? str(output['plan']) : '') || str(input['plan'])
      if (plan && !failed) return { type: 'generic', text: plan, label: 'План', hideArgs: true }
      break
    }
    case 'WebFetch':
    case 'WebSearch':
      if (isObject(output)) return webView(item.name, input, output)
      break
    // A failed call published nothing: its words stay the plain view's.
    case 'Artifact': {
      const artifact = failed ? null : artifactView(input, output)
      if (artifact) return artifact
      break
    }
    default:
      break
  }
  return { type: 'generic', text: failed ? resultText(item) : plainResult(resultText(item)) }
}

function withTime(word: string, item: ToolCardItem): string {
  const ms = item.durationMs
  return ms !== undefined && ms >= MIN_PRINTED_MS ? `${word} · ${seconds(ms)}` : word
}

/** The right-hand side of a folded card: what came of the call, in a few words. */
export function toolOutcome(item: ToolCardItem, view: ToolView): string {
  const failed = item.kind === 'toolError'

  switch (view.type) {
    case 'command':
      if (failed) return withTime('ошибка', item)
      if (view.interrupted) return 'прервано'
      if (view.backgroundTaskId) return 'в фоне'
      return withTime('готово', item)

    case 'edit':
      return failed ? 'ошибка' : `+${view.added} −${view.removed}`

    case 'write':
      if (failed) return 'ошибка'
      return view.created ? `новый · ${lines(view.totalLines)}` : `+${view.added} −${view.removed}`

    case 'read': {
      if (failed) return 'ошибка'
      if (view.media) return mediaOutcome(view.media)
      if (view.numLines === 0) return 'готово'
      if (view.numLines < view.totalLines) {
        const last = view.startLine + view.numLines - 1
        return `строки ${view.startLine}–${last} из ${view.totalLines}`
      }
      return lines(view.numLines)
    }

    case 'search': {
      if (failed) return 'ошибка'
      return found(view.count, view.unit)
    }

    case 'web': {
      if (failed) return 'ошибка'
      if (view.status !== undefined) {
        const size = isObject(item.output) ? num(item.output['bytes']) : undefined
        return size !== undefined ? `${view.status} · ${bytes(size)}` : view.status
      }
      const n = view.results.length
      return n > 0 ? `${n} ${plural(n, 'результат', 'результата', 'результатов')}` : 'готово'
    }

    case 'artifact':
      return failed ? 'ошибка' : artifactOutcome(view, item.output)

    default:
      return failed ? 'ошибка' : 'готово'
  }
}

/** «12 файлов», «3 совпадения»: how much a search found, in its own unit. */
export function found(n: number, unit: Extract<ToolView, { type: 'search' }>['unit']): string {
  switch (unit) {
    case 'files':
      return `${n} ${plural(n, 'файл', 'файла', 'файлов')}`
    case 'matches':
      return `${n} ${plural(n, 'совпадение', 'совпадения', 'совпадений')}`
    case 'entries':
      return `${n} ${plural(n, 'элемент', 'элемента', 'элементов')}`
    case 'tools':
      return `${n} ${plural(n, 'инструмент', 'инструмента', 'инструментов')}`
    default:
      return lines(n)
  }
}

/** «картинка · 20 КБ», «3 ячейки»: a read file that has no lines. */
export function mediaOutcome(media: Media): string {
  const size = media.size !== undefined ? ` · ${bytes(media.size)}` : ''
  const n = media.count ?? 0
  switch (media.kind) {
    case 'image':
      return `картинка${size}`
    case 'pdf':
      return `PDF${size}`
    case 'notebook':
      return `${n} ${plural(n, 'ячейка', 'ячейки', 'ячеек')}`
    default:
      return `${n} ${plural(n, 'страница', 'страницы', 'страниц')}`
  }
}

/** A bare acknowledgement from a tool says nothing a person can use. */
const ACK = /^(ok(ay)?|done|success)\.?$/i

/** A tool's own words, a bare «ok» said as «готово». */
function plainResult(text: string): string {
  return ACK.test(text.trim()) ? 'готово' : text
}

/**
 * What a folded card shows on the right: nothing while the call runs; for a
 * tool Qclod has no view of, its own summary, a bare «ok» said as «готово».
 */
export function cardOutcome(item: ToolCardItem, view: ToolView): string {
  if (item.kind === 'tool' && item.state === 'running') return ''
  if (view.type === 'generic' && item.kind === 'tool' && item.summary) {
    return plainResult(item.summary)
  }
  return toolOutcome(item, view)
}
