import { splitLineSuffix } from '../../shared/pathCandidates'

/** What a markdown link's address names: a web page, a local file (with its line), or nothing to follow. */
export type LinkTarget = { kind: 'web'; url: string } | { kind: 'file'; path: string } | { kind: 'none' }

/** A scheme (`file:`, `vscode:`, `javascript:`) that is not a drive letter. */
const SCHEME = /^[a-z][a-z0-9+.-]+:/i

function decoded(text: string): string {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}

/**
 * Where a link goes. Only http(s) goes to the browser; another scheme goes
 * nowhere; an anchor of its own page (`#раздел`) neither. A file keeps a line
 * written as `#L10`; any other `#anchor` is dropped, and `%20` is a space.
 */
export function linkTarget(href: string): LinkTarget {
  const h = href.trim()
  if (/^https?:\/\//i.test(h)) return { kind: 'web', url: h }
  if (h === '' || h.startsWith('#') || SCHEME.test(h)) return { kind: 'none' }
  const hash = h.indexOf('#')
  const path = hash === -1 || /^#L\d+/.test(h.slice(hash)) ? h : h.slice(0, hash)
  return path === '' ? { kind: 'none' } : { kind: 'file', path: decoded(path) }
}

/** Already a place of its own: a drive, the root, a network share, the home folder. */
function isAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\') || /^~([\\/]|$)/.test(path)
}

/**
 * A path written in a document, as a path from where the document lies:
 * `../img/a.png` in `C:\p\docs\guide.md` is `C:\p\img\a.png`. The separator is
 * the document's own (a server's file has `/`); a line suffix stays on.
 */
export function docPath(docFile: string, written: string): string {
  const { path } = splitLineSuffix(written)
  const suffix = written.slice(path.length)
  if (isAbsolute(path)) return written
  const sep = /^[A-Za-z]:/.test(docFile) || (docFile.includes('\\') && !docFile.startsWith('/')) ? '\\' : '/'
  const parts = docFile.split(/[\\/]/)
  parts.pop()
  for (const segment of path.split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue
    // Never above the drive or the root: «C:\..» is «C:\».
    if (segment === '..') {
      if (parts.length > 1) parts.pop()
      continue
    }
    parts.push(segment)
  }
  return parts.join(sep) + suffix
}

/** A document the viewer shows rendered: markdown by its extension. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path)
}
