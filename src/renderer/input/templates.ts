import { score } from '../../shared/commandFilter'
import { clip } from '../../shared/format'
import { projectName } from '../../shared/projects'
import type { PromptTemplate } from '../../shared/types'
import type { InlineMenuItem } from '../components/InlineMenu'
import { fold } from '../palette/rank'

/**
 * Prompt templates in the input (решение 1): a template is always put in at
 * the caret, and its first `{{что подставить}}` comes selected — typing
 * replaces it, the way a form field would.
 */

/** A template's row in the `/` list: `tpl:<id>`, so a command of the same name stays itself. */
export const TEMPLATE_ITEM_PREFIX = 'tpl:'

/** How many templates a list shows. */
const TEMPLATE_CAP = 8
/** A body's search covers its start: past it, any letters would fit. */
const BODY_SEARCH = 200
/** A body match ranks below a title match of the same quality. */
const BODY_PENALTY = 50

const PLACE = /\{\{[^{}\n]*\}\}/

/** What Qclod knows by itself when a template is used; a name is matched whatever its case. */
export interface TemplateVars {
  /** The folder's name. */
  project: string
  /** The folder itself (cwd). */
  path: string
  /** The git branch, '' when there is none or it is not known yet. */
  branch: string
  /** YYYY-MM-DD, local. */
  date: string
  /** «Windows», «macOS» or «Linux». */
  os: string
}

/** The names, in the order the manager's hint lists them. */
export const TEMPLATE_VAR_NAMES = ['project', 'path', 'branch', 'date', 'os'] as const

const AUTO_VAR = /\{\{\s*(project|path|branch|date|os)\s*\}\}/gi

const OS_NAME: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** The variables of one chat, from what the window knows about it. */
export function templateVars(ctx: { cwd: string; branch?: string | null; platform: string; now?: Date }): TemplateVars {
  const now = ctx.now ?? new Date()
  return {
    project: projectName(ctx.cwd),
    path: ctx.cwd,
    branch: ctx.branch ?? '',
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    os: OS_NAME[ctx.platform] ?? 'Linux'
  }
}

/**
 * `{{project}}`, `{{path}}`, `{{branch}}`, `{{date}}` and `{{os}}` filled in
 * (any case, spaces inside the braces allowed). Every other `{{…}}` stays a
 * place for the person to fill.
 */
export function fillTemplateVars(body: string, vars: TemplateVars): string {
  return body.replace(AUTO_VAR, (_whole, name: string) => vars[name.toLowerCase() as keyof TemplateVars])
}

/** A `{{…}}` is left: the text waits for a hand, it is not to be sent as it is. */
export function hasPlaceholder(body: string): boolean {
  return PLACE.test(body)
}

export interface InsertResult {
  text: string
  selStart: number
  selEnd: number
}

/** Вставка на место выделения; выделяется первое {{…}} из вставленного, иначе курсор в конец вставки. */
export function insertTemplate(draft: string, selStart: number, selEnd: number, body: string): InsertResult {
  const start = Math.max(0, Math.min(selStart, draft.length))
  const end = Math.max(start, Math.min(selEnd, draft.length))
  const text = draft.slice(0, start) + body + draft.slice(end)
  const place = PLACE.exec(body)
  if (place) return { text, selStart: start + place.index, selEnd: start + place.index + place[0].length }
  return { text, selStart: start + body.length, selEnd: start + body.length }
}

/** Из списка `/`: заменяет «/запрос» (draft.slice(0, caret)) на текст шаблона. */
export function applyTemplateFromSlash(draft: string, caret: number, body: string): InsertResult {
  return insertTemplate(draft, 0, caret, body)
}

/** A body's first line that says something, for a row's second part. */
export function firstLine(body: string): string {
  const line = body.split('\n').find((l) => l.trim() !== '') ?? ''
  return clip(line.trim(), 80)
}

/** Newest first; `first` (an empty chat's starters, in their order) go before the rest. */
function newestFirst(templates: PromptTemplate[], first: PromptTemplate[] = []): PromptTemplate[] {
  const newest = [...templates].sort((a, b) => b.updatedAt - a.updatedAt)
  if (first.length === 0) return newest
  const lead = new Set(first.map((t) => t.id))
  return [...first, ...newest.filter((t) => !lead.has(t.id))]
}

/**
 * The `/` list's templates, after Claude Code's commands: by title, or the
 * newest with nothing typed. `first` — the starters of an empty chat — lead
 * the list, and win among equal matches.
 */
export function templateItems(templates: PromptTemplate[], query: string, first: PromptTemplate[] = []): InlineMenuItem[] {
  const needle = fold(query.trim())
  const chosen =
    needle === ''
      ? newestFirst(templates, first).slice(0, TEMPLATE_CAP)
      : newestFirst(templates, first)
          .map((t) => ({ t, p: score(fold(t.title), needle) }))
          .filter((e): e is { t: PromptTemplate; p: number } => e.p !== null)
          .sort((a, b) => b.p - a.p)
          .slice(0, TEMPLATE_CAP)
          .map((e) => e.t)
  return chosen.map((t) => {
    const secondary = firstLine(t.body)
    return {
      id: `${TEMPLATE_ITEM_PREFIX}${t.id}`,
      primary: t.title,
      ...(secondary ? { secondary } : {}),
      hint: 'шаблон'
    }
  })
}

export interface TemplateHit {
  id: string
  title: string
  preview: string
  points: number
}

/**
 * Ctrl+K's templates: by title, or by the start of the text a little lower;
 * newest first among equals, after `first` (an empty chat's starters).
 */
export function templateHits(
  templates: PromptTemplate[],
  query: string,
  limit = TEMPLATE_CAP,
  first: PromptTemplate[] = []
): TemplateHit[] {
  const needle = fold(query.trim())
  const hits: TemplateHit[] = []
  for (const t of newestFirst(templates, first)) {
    let points: number | null = 0
    if (needle !== '') {
      const byTitle = score(fold(t.title), needle)
      const byBody = score(fold(t.body.slice(0, BODY_SEARCH)), needle)
      const fromBody = byBody === null ? null : byBody - BODY_PENALTY
      points = byTitle === null ? fromBody : fromBody === null ? byTitle : Math.max(byTitle, fromBody)
    }
    if (points !== null) hits.push({ id: t.id, title: t.title, preview: firstLine(t.body), points })
  }
  // A stable sort: equals keep the newest-first order.
  return hits.sort((a, b) => b.points - a.points).slice(0, limit)
}
