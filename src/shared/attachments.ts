import type { RibbonItem } from './types'

/**
 * What the agent hands the person: files it sends (SendUserFile), pictures a
 * tool returns (image blocks in a tool_result, a screenshot) and pictures it
 * reads. Pure: decides only what is an attachment; reading is main's job.
 */

export type FileKind = 'image' | 'markdown' | 'text' | 'code' | 'pdf' | 'archive' | 'other'

export interface AttachedFile {
  /** As the agent wrote it: absolute or relative to the chat's folder. */
  path: string
  name: string
}

/** A picture that came inside the result itself, already a data URL. */
export interface InlineImage {
  mediaType: string
  dataUrl: string
}

export interface AttachmentSet {
  files: AttachedFile[]
  images: InlineImage[]
  caption: string
}

/** The most files one card lists; the call's own card stays the full record. */
export const MAX_ATTACHED = 24
/** An inline picture heavier than this (base64 characters) is not carried to the window. */
export const INLINE_IMAGE_MAX = 1_500_000
export const INLINE_IMAGES_MAX = 8

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const TEXT_EXT = new Set(['txt', 'log', 'csv', 'tsv', 'ini', 'cfg', 'conf', 'env'])
const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'py', 'sh', 'bash', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h',
  'cpp', 'hpp', 'cs', 'swift', 'php', 'lua', 'sql', 'yaml', 'yml', 'toml', 'css', 'scss', 'html', 'xml'
])
const ARCHIVE_EXT = new Set(['zip', '7z', 'rar', 'tar', 'gz', 'tgz'])

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]! : path
}

function extOf(path: string): string {
  const name = baseName(path)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function fileKind(path: string): FileKind {
  const ext = extOf(path)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'pdf') return 'pdf'
  if (TEXT_EXT.has(ext)) return 'text'
  if (CODE_EXT.has(ext)) return 'code'
  if (ARCHIVE_EXT.has(ext)) return 'archive'
  return 'other'
}

/** Markdown, text and code open in the pane's viewer. */
export function isViewable(kind: FileKind): boolean {
  return kind === 'markdown' || kind === 'text' || kind === 'code'
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function pathOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (isObject(value)) {
    for (const key of ['path', 'file_path', 'filePath', 'file']) {
      const v = value[key]
      if (typeof v === 'string' && v.trim() !== '') return v.trim()
    }
  }
  return ''
}

/**
 * The files SendUserFile names. Its input is not in the SDK's typings, so
 * every plausible spelling is read: one path (`path`, `file_path`, `file`) or
 * a list (`paths`, `files`, of strings or of objects with a path), and the
 * caption under `caption`, `message`, `description` or `text`.
 */
export function sendUserFileInput(input: Record<string, unknown> | undefined): {
  files: AttachedFile[]
  caption: string
} {
  if (!input) return { files: [], caption: '' }
  const raw: string[] = []
  for (const key of ['path', 'file_path', 'filePath', 'file']) {
    const p = pathOf(input[key])
    if (p) raw.push(p)
  }
  for (const key of ['paths', 'files', 'file_paths', 'attachments']) {
    const list = input[key]
    if (Array.isArray(list)) for (const entry of list) raw.push(pathOf(entry))
  }
  const files = [...new Set(raw.filter(Boolean))]
    .slice(0, MAX_ATTACHED)
    .map((path) => ({ path, name: baseName(path) }))
  let caption = ''
  for (const key of ['caption', 'message', 'description', 'text']) {
    const v = input[key]
    if (typeof v === 'string' && v.trim() !== '') {
      caption = v.trim().slice(0, 300)
      break
    }
  }
  return { files, caption }
}

/** The image blocks of a tool_result's content, as data URLs; too heavy ones are left out. */
export function inlineImagesOf(content: unknown): InlineImage[] {
  if (!Array.isArray(content)) return []
  const out: InlineImage[] = []
  for (const block of content) {
    if (!isObject(block) || block['type'] !== 'image') continue
    const source = block['source']
    if (!isObject(source) || source['type'] !== 'base64') continue
    const mediaType = typeof source['media_type'] === 'string' ? source['media_type'] : ''
    const data = typeof source['data'] === 'string' ? source['data'] : ''
    if (!/^image\/(png|jpeg|gif|webp)$/.test(mediaType) || data === '' || data.length > INLINE_IMAGE_MAX) continue
    out.push({ mediaType, dataUrl: `data:${mediaType};base64,${data}` })
    if (out.length >= INLINE_IMAGES_MAX) break
  }
  return out
}

/**
 * What a call hands over, or null when it hands nothing (then it is an
 * ordinary tool card and may fold into a group). A failed call is never one.
 */
export function attachmentsOf(item: RibbonItem): AttachmentSet | null {
  if (item.kind !== 'tool') return null
  const images = item.images ?? []
  if (item.name === 'SendUserFile') {
    const { files, caption } = sendUserFileInput(item.input)
    return files.length > 0 || images.length > 0 ? { files, images, caption } : null
  }
  // A picture read from disk: the Read tool on a file whose name says it is one.
  if (item.name === 'Read' && item.input) {
    const path = pathOf(item.input['file_path'])
    if (path && fileKind(path) === 'image') return { files: [{ path, name: baseName(path) }], images: [], caption: '' }
  }
  return images.length > 0 ? { files: [], images, caption: '' } : null
}

const IMAGE_IN_TEXT = /(?:[A-Za-z]:[\\/]|\.{0,2}[\\/]|~[\\/])?[^\s"'<>|*?`()[\]]+\.(?:png|jpe?g|gif|webp)\b/gi

/** Candidate image paths in an answer's text (main still checks each against the disk). */
export function imagePathsInText(text: string): string[] {
  const found = new Set<string>()
  for (const m of text.matchAll(IMAGE_IN_TEXT)) {
    const p = m[0].replace(/^[,:;!?]+/, '')
    if (p.includes('://') || p.length > 400) continue
    found.add(p)
    if (found.size >= MAX_ATTACHED) break
  }
  return [...found]
}
