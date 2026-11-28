import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import type { FileSource, ResolvedPath } from '../../shared/types'
import { pathTexts } from '../paths/linkify'
import { LinkedText, PathLink } from '../paths/PathLink'
import { useResolvedPaths } from '../paths/useResolvedPaths'
import { parseMarkdown, type Block, type ListItem, type Span } from './parse'
import { highlight } from './highlight'
import { docPath, linkTarget } from './docLinks'
import './Markdown.css'

/**
 * A markdown file shown rendered in the viewer (1.0.3): its links and
 * pictures are read from where the file lies, a link to a file opens there.
 */
export interface MarkdownDoc {
  /** The file's own absolute path. */
  path: string
  source: FileSource
  /** A link to a file or folder that exists. */
  open: (target: ResolvedPath) => void
}

/** The tab whose folder the paths in this text are relative to, and which of them exist. */
const Paths = createContext<{ tabId: string; resolved: ReadonlyMap<string, ResolvedPath>; doc?: MarkdownDoc } | null>(
  null
)

/** The text main is asked about for a link's or a picture's address; null — nothing local. */
function addressKey(href: string, doc: MarkdownDoc | undefined): string | null {
  const target = linkTarget(href)
  if (target.kind !== 'file') return null
  return doc ? docPath(doc.path, target.path) : target.path
}

/**
 * The path candidates of an answer: its text and inline code. A code block
 * is code, not a mention; a link's words are the link's, and its address a
 * candidate of its own. In a document, only addresses: a path in its prose is
 * relative to who knows what.
 */
function candidateTexts(blocks: Block[], doc?: MarkdownDoc): string[] {
  const out = new Set<string>()
  const spans = (list: Span[]): void => {
    for (const span of list) {
      if (span.kind === 'text') {
        if (!doc) for (const t of pathTexts(span.text)) out.add(t)
      } else if (span.kind === 'code') {
        if (!doc) for (const t of pathTexts(span.text, true)) out.add(t)
      } else if (span.kind === 'link' || span.kind === 'image') {
        const key = addressKey(span.kind === 'link' ? span.href : span.src, doc)
        if (key !== null && (span.kind === 'link' || doc)) out.add(key)
      } else spans(span.spans)
    }
  }
  const walk = (list: Block[]): void => {
    for (const block of list) {
      switch (block.kind) {
        case 'paragraph':
        case 'heading':
          spans(block.spans)
          break
        case 'list':
          for (const item of block.items) {
            spans(item.spans)
            walk(item.children)
          }
          break
        case 'quote':
          walk(block.blocks)
          break
        case 'table':
          for (const cell of block.head) spans(cell)
          for (const row of block.rows) for (const cell of row) spans(cell)
          break
        default:
          break
      }
    }
  }
  walk(blocks)
  return [...out]
}

/**
 * Renders what the agent wrote the way it meant it.
 *
 * Everything here is React elements built from parsed data — there is no HTML
 * string anywhere, so nothing in an answer can become markup. A link opens in
 * the browser rather than navigating the window away from the app.
 */
export function Markdown({
  text,
  tabId,
  streaming = false,
  doc
}: {
  text: string
  /** Paths in the text become links for this tab; without it the text stays text. */
  tabId?: string
  /** A text still being written asks nothing: half a path is not worth a lookup. */
  streaming?: boolean
  /** A markdown file in the viewer: addresses are read from where it lies. */
  doc?: MarkdownDoc
}): JSX.Element {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  const raws = useMemo(() => (tabId && !streaming ? candidateTexts(blocks, doc) : []), [blocks, tabId, streaming, doc])
  const resolved = useResolvedPaths(tabId ?? '', raws)
  const paths = useMemo(() => (tabId ? { tabId, resolved, ...(doc ? { doc } : {}) } : null), [tabId, resolved, doc])
  return (
    <Paths.Provider value={paths}>
      <div className={doc ? 'md md-doc' : 'md'}>{blocks.map(renderBlock)}</div>
    </Paths.Provider>
  )
}

/**
 * A link: http(s) to the browser; an address of a file that exists — to the
 * file (in a document: opened in the viewer; in the ribbon: as a path is);
 * anything else stays its words.
 */
function MdLink({ href, spans }: { href: string; spans: Span[] }): JSX.Element {
  const paths = useContext(Paths)
  const target = linkTarget(href)
  // The label belongs to the address: no file link nested inside it.
  const label = <Paths.Provider value={null}>{spans.map(renderSpan)}</Paths.Provider>
  if (target.kind === 'web') {
    return (
      <a
        className="md-link"
        href={safeHref(target.url)}
        onClick={(e) => {
          // The window is the app; a link belongs in the browser.
          e.preventDefault()
          void window.qclod.openExternal(target.url)
        }}
      >
        {label}
      </a>
    )
  }
  const key = paths ? addressKey(href, paths.doc) : null
  const found = key !== null ? paths?.resolved.get(key) : undefined
  if (!paths || !found) return <span className="md-link-text">{label}</span>
  if (!paths.doc) {
    return (
      <PathLink tabId={paths.tabId} target={found}>
        {label}
      </PathLink>
    )
  }
  const doc = paths.doc
  return (
    <a
      className="md-link"
      data-testid="md-file-link"
      href="#"
      title={found.absPath}
      onClick={(e) => {
        e.preventDefault()
        doc.open(found)
      }}
    >
      {label}
    </a>
  )
}

/**
 * A picture of the document, by a path from where it lies, read the way the
 * viewer reads a file. A web picture is not fetched: its words link to it.
 */
function MdImage({ src, alt }: { src: string; alt: string }): JSX.Element {
  const paths = useContext(Paths)
  const target = linkTarget(src)
  const key = paths?.doc ? addressKey(src, paths.doc) : null
  const found = key !== null ? paths?.resolved.get(key) : undefined
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const tabId = paths?.tabId
  const source = paths?.doc?.source
  const abs = found && !found.isDir ? found.absPath : null
  useEffect(() => {
    if (!abs || !tabId || !source) return
    let live = true
    window.qclod
      .readForViewer(source, tabId, abs)
      .then((c) => live && c.kind === 'image' && setDataUrl(c.dataUrl))
      .catch(() => undefined)
    return () => {
      live = false
    }
    // The source by its kind and host: a new object for the same place reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abs, tabId, source?.kind, source?.kind === 'remote' ? source.hostId : ''])
  if (dataUrl) return <img className="md-image" data-testid="md-image" src={dataUrl} alt={alt} />
  if (target.kind === 'web') return <MdLink href={src} spans={[{ kind: 'text', text: alt || src }]} />
  return <span className="md-image-alt">{alt || src}</span>
}

/** Text, with the paths in it as links where the context knows of any. */
function Linked({ text, code = false }: { text: string; code?: boolean }): JSX.Element {
  const paths = useContext(Paths)
  if (!paths || paths.resolved.size === 0) return <>{text}</>
  return <LinkedText tabId={paths.tabId} text={text} resolved={paths.resolved} code={code} />
}

function renderBlock(block: Block, index: number): JSX.Element {
  switch (block.kind) {
    case 'heading': {
      const Tag = (`h${Math.min(6, block.level + 1)}`) as 'h2'
      return (
        <Tag key={index} className={`md-h md-h${block.level}`}>
          {block.spans.map(renderSpan)}
        </Tag>
      )
    }

    case 'code':
      return <CodeBlock key={index} language={block.language} code={block.code} />

    case 'list':
      return block.ordered ? (
        <ol key={index} className="md-list" start={block.start}>
          {block.items.map(renderItem)}
        </ol>
      ) : (
        <ul key={index} className="md-list">
          {block.items.map(renderItem)}
        </ul>
      )

    case 'quote':
      return (
        <blockquote key={index} className="md-quote">
          {block.blocks.map(renderBlock)}
        </blockquote>
      )

    case 'rule':
      return <hr key={index} className="md-rule" />

    case 'table':
      return (
        <div key={index} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {block.head.map((cell, at) => (
                  <th key={at}>{cell.map(renderSpan)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowAt) => (
                <tr key={rowAt}>
                  {row.map((cell, at) => (
                    <td key={at}>{cell.map(renderSpan)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )

    default:
      return (
        <p key={index} className="md-p">
          {block.spans.map(renderSpan)}
        </p>
      )
  }
}

function renderItem(item: ListItem, index: number): JSX.Element {
  return (
    <li key={index} className={item.checked === undefined ? undefined : 'md-task'}>
      {item.checked !== undefined && (
        <span className={`md-check${item.checked ? ' is-done' : ''}`} aria-hidden>
          {item.checked && <Check size={11} strokeWidth={3} />}
        </span>
      )}
      {item.spans.map(renderSpan)}
      {item.children.map(renderBlock)}
    </li>
  )
}

function renderSpan(span: Span, index: number): JSX.Element {
  switch (span.kind) {
    case 'code':
      return (
        <code key={index} className="md-code">
          <Linked text={span.text} code />
        </code>
      )
    case 'strong':
      return <strong key={index}>{span.spans.map(renderSpan)}</strong>
    case 'em':
      return <em key={index}>{span.spans.map(renderSpan)}</em>
    case 'strike':
      return <s key={index}>{span.spans.map(renderSpan)}</s>
    case 'link':
      return <MdLink key={index} href={span.href} spans={span.spans} />
    case 'image':
      return <MdImage key={index} src={span.src} alt={span.alt} />
    default:
      return (
        <span key={index}>
          <Linked text={span.text} />
        </span>
      )
  }
}

/** Only http(s) ever becomes a real href; anything else is inert text. */
function safeHref(href: string): string | undefined {
  return /^https?:\/\//i.test(href) ? href : undefined
}

function CodeBlock({ language, code }: { language: string; code: string }): JSX.Element {
  const lines = useMemo(() => highlight(code, language), [code, language])

  return (
    <div className="md-codeblock" data-testid="md-code">
      <div className="md-codeblock-head">
        <span className="md-codeblock-lang">{language || 'код'}</span>
        <button
          type="button"
          className="md-copy"
          data-testid="md-copy"
          title="Копировать код"
          onClick={() => void navigator.clipboard.writeText(code)}
        >
          копировать
        </button>
      </div>
      <pre className="md-pre">
        <code>
          {lines.map((line, at) => (
            <span key={at} className="md-line">
              {line.map((token, tokenAt) => (
                <span key={tokenAt} className={`tok-${token.kind}`}>
                  {token.text}
                </span>
              ))}
              {'\n'}
            </span>
          ))}
        </code>
      </pre>
    </div>
  )
}
