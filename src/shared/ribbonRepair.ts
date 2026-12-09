import type { RibbonItem } from './types'

/**
 * Hotfix 1.0.5: a ribbon item the window draws is whole — the strings a card
 * reads are strings — or it is not drawn at all. A card patched from one kind
 * into another (a refused question once became a tool error without a tool
 * name) took the whole pane down on `name.startsWith`; a chat that already
 * holds such an item must open after the update rather than fall over again.
 */

/** Per kind, the fields a card reads as text. */
const TEXT_FIELDS: Partial<Record<string, readonly string[]>> = {
  user: ['text'],
  agentText: ['text'],
  thinking: ['text'],
  tool: ['toolUseId', 'name', 'target', 'summary', 'detail'],
  toolError: ['toolUseId', 'name', 'target', 'error'],
  subagent: ['toolUseId', 'name', 'task', 'summary'],
  agentMessage: ['text'],
  permission: ['requestId', 'toolName', 'target'],
  plan: ['requestId', 'text'],
  question: ['toolUseId'],
  notice: ['text']
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The item made whole, or null when it cannot be (no id, no kind). Never throws. */
export function repairRibbonItem(given: unknown): RibbonItem | null {
  if (!isObject(given)) return null
  if (typeof given['id'] !== 'string' || typeof given['kind'] !== 'string') return null
  const fields = TEXT_FIELDS[given['kind']]
  let item: Record<string, unknown> = given
  const fix = (key: string, value: unknown): void => {
    if (item === given) item = { ...given }
    item[key] = value
  }
  for (const key of fields ?? []) {
    if (typeof item[key] !== 'string') fix(key, item[key] == null ? '' : String(item[key]))
  }
  if (given['kind'] === 'question') {
    const questions = Array.isArray(given['questions']) ? given['questions'] : []
    const whole = questions
      .filter(isObject)
      .map((q) => ({
        ...q,
        question: typeof q['question'] === 'string' ? q['question'] : '',
        header: typeof q['header'] === 'string' ? q['header'] : '',
        options: (Array.isArray(q['options']) ? q['options'] : []).filter(isObject).map((o) => ({
          ...o,
          label: typeof o['label'] === 'string' ? o['label'] : '',
          description: typeof o['description'] === 'string' ? o['description'] : ''
        }))
      }))
    fix('questions', whole)
    const answers = given['answers']
    if (answers !== null && !isObject(answers)) fix('answers', null)
  }
  if (given['kind'] === 'user' && !Array.isArray(given['attachments'])) fix('attachments', [])
  return item as unknown as RibbonItem
}

/** A whole ribbon: broken items made whole, hopeless ones left out. */
export function repairRibbon(items: readonly unknown[]): RibbonItem[] {
  const out: RibbonItem[] = []
  for (const given of items) {
    const item = repairRibbonItem(given)
    if (item) out.push(item)
  }
  return out
}
