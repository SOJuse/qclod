import { nativeImage } from 'electron'

/**
 * A picture shrunk for a card: the longer side at most `maxSide`. A JPEG when it
 * is opaque (small), a PNG when it has transparency (a JPEG would turn it
 * black). Null when the bytes do not decode.
 */
export function makeThumbnail(
  bytes: Buffer,
  maxSide: number
): { dataUrl: string; width: number; height: number } | null {
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0) return null
  const scale = Math.min(1, maxSide / Math.max(width, height))
  const small =
    scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' }) : image
  const size = small.getSize()
  const bitmap = small.toBitmap()
  let alpha = false
  for (let i = 3; i < bitmap.length; i += 4) {
    if (bitmap[i] !== 255) {
      alpha = true
      break
    }
  }
  const dataUrl = alpha
    ? `data:image/png;base64,${small.toPNG().toString('base64')}`
    : `data:image/jpeg;base64,${small.toJPEG(82).toString('base64')}`
  return { dataUrl, width: size.width, height: size.height }
}
