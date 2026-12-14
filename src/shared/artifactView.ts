// 1.1.0: the `Artifact` tool's card — what was published (or listed, or read) and its address,
// which opens in Qclod's «Просмотр». Shapes are ArtifactInput/ArtifactOutput of sdk-tools.d.ts;
// a field that is missing gives a plainer view, an output with no address at all — none (null).
import { webUrl } from './webLinks'

export interface ArtifactLink {
  title: string
  url: string
  /** «мой», «общий», «закреплён» — what the list says of it, in a few words. */
  note: string
}

export interface ArtifactView {
  type: 'artifact'
  /** The call's `action`; absent in the input, it is a publish. */
  action: string
  title: string
  version: string
  /** The artifact's page; '' for a list. */
  url: string
  /** The local file that was published. */
  path: string
  /** `action: 'list'`: the artifacts found. */
  items: ArtifactLink[]
  /** How many there are when the list shows only some. */
  total?: number
  warnings: string[]
  /** `action: 'read'`: what was read from the page. */
  text: string
}

type Obj = Record<string, unknown>

const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
/** Only a plain web address is ever offered as a link. */
const web = (v: unknown): string => (webUrl(v) ? (v as string) : '')

function itemNote(entry: Obj): string {
  const notes: string[] = []
  if (entry['rel'] === 'mine') notes.push('мой')
  else if (entry['rel'] === 'shared') notes.push('общий')
  if (entry['pinned'] === true) notes.push('закреплён')
  const updated = str(entry['updatedAt'])
  if (updated) notes.push(updated.slice(0, 10))
  return notes.join(' · ')
}

/** The opened card of an `Artifact` call; null — nothing in it to show as an artifact (the plain view takes it). */
export function artifactView(input: Obj, output: unknown): ArtifactView | null {
  const out = isObject(output) ? output : {}
  const listed = Array.isArray(out['artifacts'])
  const items: ArtifactLink[] = []
  for (const entry of listed ? (out['artifacts'] as unknown[]) : []) {
    if (!isObject(entry)) continue
    const url = web(entry['url'])
    if (url) items.push({ title: str(entry['title']) || url, url, note: itemNote(entry) })
  }
  // read / watch / unwatch / an uploaded asset carry the address one level down.
  const nested = [out['read'], out['watch'], out['unwatch'], out['written']].find(isObject) ?? {}
  const url = listed ? '' : web(out['url']) || web(nested['url']) || web(input['url'])
  if (!listed && !url) return null

  const version = out['version']
  const total = out['total']
  return {
    type: 'artifact',
    action: str(input['action']) || 'publish',
    title: str(out['title']) || str(nested['title']) || str(input['title']),
    version: typeof version === 'string' ? version : typeof version === 'number' ? String(version) : '',
    url,
    path: str(out['path']) || str(input['file_path']),
    items,
    ...(typeof total === 'number' && Number.isFinite(total) && total > items.length ? { total } : {}),
    warnings: Array.isArray(out['warnings']) ? out['warnings'].filter((w): w is string => typeof w === 'string') : [],
    text: str(nested['result'])
  }
}

/** The right-hand side of the folded card. */
export function artifactOutcome(view: ArtifactView, output: unknown): string {
  if (view.url === '') {
    const n = view.items.length
    const mod10 = n % 10
    const mod100 = n % 100
    const word = mod10 === 1 && mod100 !== 11 ? 'артефакт' : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'артефакта' : 'артефактов'
    return `${n} ${word}`
  }
  if (view.action !== 'publish') return 'готово'
  const out = isObject(output) ? output : {}
  if (out['unchanged'] === true) return 'без изменений'
  return out['updated'] === true ? 'обновлён' : 'опубликован'
}
