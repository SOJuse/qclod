import { useMemo, useState } from 'react'
import {
  Archive,
  File as FileIcon,
  FileCode,
  FileImage,
  FileText,
  FolderOpen,
  Eye,
  ExternalLink,
  Paperclip
} from 'lucide-react'
import { bytes, plural } from '../../../shared/format'
import { fileKind, isViewable, type AttachmentSet, type FileKind } from '../../../shared/attachments'
import type { ResolvedPath, TabId } from '../../../shared/types'
import { useResolvedPaths } from '../../paths/useResolvedPaths'
import { useAppStore } from '../../state/useAppStore'
import { Lightbox, type LightboxImage } from './Lightbox'
import { useFilePreview } from './useFilePicture'
import './Attachments.css'

export const ATTACH_TEXTS = {
  open: 'Открыть',
  download: 'Скачать и открыть',
  reveal: 'Показать в папке',
  view: 'Посмотреть',
  missing: 'Файла нет или он не из этого чата',
  openFailed: 'Не удалось открыть'
} as const

const KIND_LABEL: Record<FileKind, string> = {
  image: 'Картинка',
  markdown: 'Markdown',
  text: 'Текст',
  code: 'Код',
  pdf: 'PDF',
  archive: 'Архив',
  other: 'Файл'
}

function KindIcon({ kind }: { kind: FileKind }): JSX.Element {
  const props = { size: 18, 'aria-hidden': true } as const
  switch (kind) {
    case 'image':
      return <FileImage {...props} />
    case 'markdown':
    case 'text':
    case 'pdf':
      return <FileText {...props} />
    case 'code':
      return <FileCode {...props} />
    case 'archive':
      return <Archive {...props} />
    default:
      return <FileIcon {...props} />
  }
}

/** «Прислал 2 картинки и файл». */
export function sentLabel(images: number, files: number): string {
  const parts: string[] = []
  if (images > 0) parts.push(`${images} ${plural(images, 'картинку', 'картинки', 'картинок')}`)
  if (files > 0) parts.push(`${files} ${plural(files, 'файл', 'файла', 'файлов')}`)
  return `Прислал ${parts.join(' и ')}`
}

/** The tab's server, if the chat is on one: the paths are there, not here. */
function useHostId(tabId: TabId): string | null {
  return useAppStore((s) => s.tabs.find((t) => t.id === tabId)?.server?.hostId ?? null)
}

interface Row {
  raw: string
  name: string
  kind: FileKind
  target: ResolvedPath | undefined
}

function Thumb({
  tabId,
  hostId,
  row,
  onOpen
}: {
  tabId: TabId
  hostId: string | null
  row: Row
  onOpen: (key: string) => void
}): JSX.Element {
  const { preview } = useFilePreview(tabId, row.target?.absPath, hostId, true)
  const src = preview?.kind === 'ok' ? preview.thumb?.dataUrl : undefined
  return (
    <button
      type="button"
      className="attach-thumb"
      data-testid="attach-thumb"
      aria-label={`Открыть «${row.name}» крупно`}
      title={row.name}
      disabled={!src}
      onClick={() => onOpen(row.raw)}
    >
      {src ? (
        <img src={src} alt={row.name} loading="lazy" draggable={false} />
      ) : (
        <span className="attach-thumb-empty" aria-hidden="true">
          <FileImage size={20} />
        </span>
      )}
    </button>
  )
}

function FileRow({ tabId, hostId, row }: { tabId: TabId; hostId: string | null; row: Row }): JSX.Element {
  const abs = row.target?.absPath
  const { preview } = useFilePreview(tabId, abs, hostId, false)
  const size = preview?.kind === 'ok' && preview.size > 0 ? ` · ${bytes(preview.size)}` : ''
  const [failed, setFailed] = useState(false)
  const viewable = isViewable(row.kind)

  const open = (): void => {
    if (!abs) return
    setFailed(false)
    void (hostId === null ? window.qclod.openPath(tabId, abs) : window.qclod.downloadAndOpen(tabId, abs)).then(
      (r) => setFailed(r === null),
      () => setFailed(true)
    )
  }
  const view = (): void => {
    if (abs) useAppStore.getState().setPaneLayer(tabId, { kind: 'file', path: abs })
  }

  return (
    <div className="attach-file" data-testid="attach-file" data-kind={row.kind}>
      <span className="attach-file-icon">
        <KindIcon kind={row.kind} />
      </span>
      <span className="attach-file-text">
        <span className="attach-file-name" title={abs ?? row.raw}>
          {row.name}
        </span>
        <span className="attach-file-meta">
          {abs ? `${KIND_LABEL[row.kind]}${size}` : ATTACH_TEXTS.missing}
        </span>
      </span>
      {abs && (
        <span className="attach-file-actions">
          {viewable && (
            <button type="button" className="btn btn-sm" data-testid="attach-view" onClick={view}>
              <Eye size={14} aria-hidden="true" />
              {ATTACH_TEXTS.view}
            </button>
          )}
          <button type="button" className="btn btn-sm" data-testid="attach-open" onClick={open}>
            <ExternalLink size={14} aria-hidden="true" />
            {hostId === null ? ATTACH_TEXTS.open : ATTACH_TEXTS.download}
          </button>
          {hostId === null && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="attach-reveal"
              onClick={() => void window.qclod.revealPath(tabId, abs)}
            >
              <FolderOpen size={14} aria-hidden="true" />
              {ATTACH_TEXTS.reveal}
            </button>
          )}
        </span>
      )}
      {failed && (
        <span className="attach-file-error" role="status">
          {ATTACH_TEXTS.openFailed}
        </span>
      )}
    </div>
  )
}

/**
 * What the agent handed over: pictures as a gallery of thumbnails (four to a
 * row; a click opens them full-screen), other files as cards. Shown at once,
 * never folded into a group of calls.
 */
export function AttachmentCard({
  set,
  tabId,
  heading = true
}: {
  set: AttachmentSet
  tabId: TabId
  heading?: boolean
}): JSX.Element {
  const hostId = useHostId(tabId)
  const raws = useMemo(() => set.files.map((f) => f.path), [set.files])
  const resolved = useResolvedPaths(tabId, raws)

  const rows: Row[] = useMemo(
    () => set.files.map((f) => ({ raw: f.path, name: f.name, kind: fileKind(f.path), target: resolved.get(f.path) })),
    [set.files, resolved]
  )
  const pictures = rows.filter((r) => r.kind === 'image' && r.target)
  const others = rows.filter((r) => r.kind !== 'image' || !r.target)

  const [viewAt, setViewAt] = useState<string | null>(null)
  const lightbox: LightboxImage[] = useMemo(
    () => [
      ...set.images.map((img, i) => ({ key: `inline:${i}`, name: `Картинка ${i + 1}`, src: img.dataUrl })),
      ...pictures.map((r) => ({ key: r.raw, name: r.name, src: '', abs: r.target!.absPath }))
    ],
    [set.images, pictures]
  )
  const start = Math.max(0, lightbox.findIndex((l) => l.key === viewAt))

  return (
    <div className="attach" data-testid="attachments">
      {heading && (
        <div className="attach-head">
          <Paperclip size={14} aria-hidden="true" />
          <span className="attach-title">{sentLabel(set.images.length + pictures.length, others.length)}</span>
          {set.caption && <span className="attach-caption">{set.caption}</span>}
        </div>
      )}
      {(set.images.length > 0 || pictures.length > 0) && (
        <div className="attach-gallery" data-testid="attach-gallery" role="group" aria-label="Картинки">
          {set.images.map((img, i) => (
            <button
              key={`inline:${i}`}
              type="button"
              className="attach-thumb"
              data-testid="attach-thumb"
              aria-label={`Открыть картинку ${i + 1} крупно`}
              onClick={() => setViewAt(`inline:${i}`)}
            >
              <img src={img.dataUrl} alt={`Картинка ${i + 1}`} loading="lazy" draggable={false} />
            </button>
          ))}
          {pictures.map((row) => (
            <Thumb key={row.raw} tabId={tabId} hostId={hostId} row={row} onOpen={setViewAt} />
          ))}
        </div>
      )}
      {others.map((row) => (
        <FileRow key={row.raw} tabId={tabId} hostId={hostId} row={row} />
      ))}
      {viewAt !== null && lightbox.length > 0 && (
        <Lightbox
          tabId={tabId}
          hostId={hostId}
          images={lightbox}
          start={start}
          onClose={() => setViewAt(null)}
        />
      )}
    </div>
  )
}

/** Image paths in an answer's text: a gallery under the text, only for files that exist. */
export function TextGallery({ paths, tabId }: { paths: string[]; tabId: TabId }): JSX.Element | null {
  const set: AttachmentSet = useMemo(
    () => ({ files: paths.map((p) => ({ path: p, name: p.split(/[\\/]/).pop() ?? p })), images: [], caption: '' }),
    [paths]
  )
  const resolved = useResolvedPaths(tabId, paths)
  if (!paths.some((p) => resolved.has(p))) return null
  const found = { ...set, files: set.files.filter((f) => resolved.has(f.path)) }
  return <AttachmentCard set={found} tabId={tabId} heading={false} />
}
