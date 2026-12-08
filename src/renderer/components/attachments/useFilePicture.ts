import { useEffect, useState } from 'react'
import type { FilePreview, TabId } from '../../../shared/types'

/** What a card knows of a file: its size, a small picture when it is one. */
export interface PictureState {
  /** null while it is being asked. */
  preview: FilePreview | null
}

const MAX_CACHED = 200
const cache = new Map<string, Promise<FilePreview>>()

function remember(key: string, value: Promise<FilePreview>): Promise<FilePreview> {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string)
  return value
}

/** Forgets the answers, for the tests. */
export function clearPictureCache(): void {
  cache.clear()
}

/**
 * The preview of one file. On this machine main shrinks the picture; on a
 * server the viewer's read brings it whole (up to 10 MB, bigger is «binary»,
 * and the card shows no picture, only «Скачать и открыть»).
 */
export function loadPreview(tabId: TabId, abs: string, hostId: string | null, image: boolean): Promise<FilePreview> {
  const key = `${tabId}\0${hostId ?? ''}\0${abs}`
  const known = cache.get(key)
  if (known) return known
  const asked: Promise<FilePreview> =
    hostId === null
      ? window.qclod.previewFile(tabId, abs)
      : image
        ? window.qclod.readForViewer({ kind: 'remote', hostId }, tabId, abs).then((content): FilePreview => {
            if (content.kind === 'image') {
              return { kind: 'ok', size: content.size, thumb: { dataUrl: content.dataUrl, width: 0, height: 0 } }
            }
            if (content.kind === 'binary') return { kind: 'ok', size: content.size }
            return { kind: 'error', message: content.kind === 'error' ? content.message : 'не картинка' }
          })
        : Promise.resolve({ kind: 'ok', size: 0 } as FilePreview)
  // A failed ask is not remembered: the next look asks again.
  const safe = asked.catch((): FilePreview => ({ kind: 'error', message: 'не удалось прочитать' }))
  void safe.then((p) => {
    if (p.kind === 'error') cache.delete(key)
  })
  return remember(key, safe)
}

export function useFilePreview(
  tabId: TabId,
  abs: string | undefined,
  hostId: string | null,
  image: boolean
): PictureState {
  const [preview, setPreview] = useState<FilePreview | null>(null)
  useEffect(() => {
    setPreview(null)
    if (!abs) return
    let live = true
    void loadPreview(tabId, abs, hostId, image).then((p) => {
      if (live) setPreview(p)
    })
    return () => {
      live = false
    }
  }, [tabId, abs, hostId, image])
  return { preview }
}

/** The picture whole, for the full-screen view; null when it cannot be read. */
export async function loadWhole(tabId: TabId, abs: string, hostId: string | null): Promise<string | null> {
  try {
    const content = await window.qclod.readForViewer(
      hostId === null ? { kind: 'local' } : { kind: 'remote', hostId },
      tabId,
      abs
    )
    return content.kind === 'image' ? content.dataUrl : null
  } catch {
    return null
  }
}

/** A picture to the clipboard as PNG, whatever it came as. */
export async function copyPicture(dataUrl: string): Promise<void> {
  const blob = await (await fetch(dataUrl)).blob()
  let png = blob
  if (blob.type !== 'image/png') {
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('png'))), 'image/png')
    )
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}
