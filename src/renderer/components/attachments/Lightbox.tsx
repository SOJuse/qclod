import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Copy, ExternalLink, FolderOpen, X } from 'lucide-react'
import { useModalSheet } from '../../ui/modalFocus'
import { copyPicture, loadPreview, loadWhole } from './useFilePicture'
import type { TabId } from '../../../shared/types'

/** One picture of the full-screen view. */
export interface LightboxImage {
  key: string
  name: string
  /** What is shown at once: the thumbnail or the inline picture. */
  src: string
  /** On disk (or on the server): the whole picture is read when the view opens. */
  abs?: string
}

export const LIGHTBOX_TEXTS = {
  dialog: 'Просмотр картинки',
  close: 'Закрыть',
  prev: 'Предыдущая',
  next: 'Следующая',
  open: 'Открыть',
  download: 'Скачать и открыть',
  reveal: 'Показать в папке',
  copy: 'Скопировать',
  copied: 'Скопировано',
  copyFailed: 'Не удалось скопировать'
} as const

/**
 * The picture over the whole window: ←/→ turn it, Esc closes (and goes no
 * further, so it does not stop the agent), Tab stays inside. The thumbnail
 * shows at once; the whole picture replaces it when main has read it.
 */
export function Lightbox({
  tabId,
  hostId,
  images,
  start,
  onClose
}: {
  tabId: TabId
  /** Set in a server chat: files are there, so «Скачать и открыть» and no «Показать в папке». */
  hostId: string | null
  images: LightboxImage[]
  start: number
  onClose: () => void
}): JSX.Element {
  const [at, setAt] = useState(Math.min(Math.max(start, 0), images.length - 1))
  const [whole, setWhole] = useState<Record<string, string>>({})
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const sheet = useRef<HTMLDivElement | null>(null)
  const onKeyDown = useModalSheet(sheet, onClose)
  const current = images[at]

  const go = useCallback(
    (step: number) => setAt((i) => (i + step + images.length) % images.length),
    [images.length]
  )

  // Focus goes into the view, so Esc and the arrows do not reach the input line behind it.
  useEffect(() => {
    sheet.current?.focus()
  }, [])

  useEffect(() => {
    if (!current?.abs || whole[current.key] !== undefined) return
    let live = true
    void loadWhole(tabId, current.abs, hostId).then((url) => {
      if (live && url) setWhole((w) => ({ ...w, [current.key]: url }))
    })
    return () => {
      live = false
    }
  }, [current, hostId, tabId, whole])

  // The gallery's thumbnail is in the cache already: the picture is there before the whole one is read.
  useEffect(() => {
    if (!current?.abs || current.src || thumbs[current.key] !== undefined) return
    let live = true
    void loadPreview(tabId, current.abs, hostId, true).then((p) => {
      if (live && p.kind === 'ok' && p.thumb) setThumbs((t) => ({ ...t, [current.key]: p.thumb!.dataUrl }))
    })
    return () => {
      live = false
    }
  }, [current, hostId, tabId, thumbs])

  useEffect(() => setNote(''), [at])

  if (!current) return <></>
  const src = whole[current.key] ?? (current.src || thumbs[current.key] || '')
  const many = images.length > 1

  const copy = (): void => {
    copyPicture(src).then(
      () => setNote(LIGHTBOX_TEXTS.copied),
      () => setNote(LIGHTBOX_TEXTS.copyFailed)
    )
  }

  return createPortal(
    <div
      className="lightbox"
      data-testid="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`${LIGHTBOX_TEXTS.dialog}: ${current.name}`}
      tabIndex={-1}
      ref={sheet}
      onKeyDown={(e) => {
        if (many && e.key === 'ArrowLeft') {
          e.preventDefault()
          e.stopPropagation()
          go(-1)
        } else if (many && e.key === 'ArrowRight') {
          e.preventDefault()
          e.stopPropagation()
          go(1)
        } else onKeyDown(e)
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <header className="lightbox-bar">
        <span className="lightbox-name" data-testid="lightbox-name" title={current.name}>
          {current.name}
        </span>
        {many && (
          <span className="lightbox-count" data-testid="lightbox-count" aria-live="polite">
            {at + 1} из {images.length}
          </span>
        )}
        <span className="lightbox-actions">
          {current.abs && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="lightbox-open"
              onClick={() =>
                void (hostId === null
                  ? window.qclod.openPath(tabId, current.abs!)
                  : window.qclod.downloadAndOpen(tabId, current.abs!))
              }
            >
              <ExternalLink size={14} aria-hidden="true" />
              {hostId === null ? LIGHTBOX_TEXTS.open : LIGHTBOX_TEXTS.download}
            </button>
          )}
          {current.abs && hostId === null && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="lightbox-reveal"
              onClick={() => void window.qclod.revealPath(tabId, current.abs!)}
            >
              <FolderOpen size={14} aria-hidden="true" />
              {LIGHTBOX_TEXTS.reveal}
            </button>
          )}
          <button type="button" className="btn btn-sm" data-testid="lightbox-copy" onClick={copy}>
            <Copy size={14} aria-hidden="true" />
            {LIGHTBOX_TEXTS.copy}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="lightbox-close"
            aria-label={LIGHTBOX_TEXTS.close}
            title={`${LIGHTBOX_TEXTS.close} (Esc)`}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </span>
      </header>
      <div className="lightbox-stage">
        {many && (
          <button
            type="button"
            className="lightbox-nav is-prev btn btn-ghost"
            data-testid="lightbox-prev"
            aria-label={LIGHTBOX_TEXTS.prev}
            onClick={() => go(-1)}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        )}
        {src ? (
          <img className="lightbox-image" data-testid="lightbox-image" src={src} alt={current.name} />
        ) : (
          <span className="lightbox-note" role="status">Читаю картинку…</span>
        )}
        {many && (
          <button
            type="button"
            className="lightbox-nav is-next btn btn-ghost"
            data-testid="lightbox-next"
            aria-label={LIGHTBOX_TEXTS.next}
            onClick={() => go(1)}
          >
            <ChevronRight size={22} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="lightbox-note" role="status" data-testid="lightbox-note">
        {note}
      </div>
    </div>,
    document.body
  )
}
