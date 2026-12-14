// 1.1.0: «Просмотр» — where its window was left (browser-window.json in userData).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const VIEWER_BOUNDS_FILE = 'browser-window.json'

export interface ViewerBounds {
  /** Absent — the system places the window. */
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

export const VIEWER_MIN = { width: 480, height: 320 }
/** The toolbar's height: the page's view starts under it (styles/browser.css keeps the same number). */
export const TOOLBAR_HEIGHT = 44
const VIEWER_MAX = 16384

export function defaultViewerBounds(): ViewerBounds {
  return { width: 1100, height: 760, maximized: false }
}

const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null)

/** A stored record made safe: sizes within reason, a place only as two whole numbers. */
export function sanitizeViewerBounds(value: unknown): ViewerBounds {
  const d = defaultViewerBounds()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return d
  const o = value as Record<string, unknown>
  const width = int(o['width'])
  const height = int(o['height'])
  const x = int(o['x'])
  const y = int(o['y'])
  const sized = width !== null && height !== null
  return {
    width: sized ? Math.min(VIEWER_MAX, Math.max(VIEWER_MIN.width, width)) : d.width,
    height: sized ? Math.min(VIEWER_MAX, Math.max(VIEWER_MIN.height, height)) : d.height,
    ...(sized && x !== null && y !== null && Math.abs(x) <= VIEWER_MAX * 4 && Math.abs(y) <= VIEWER_MAX * 4 ? { x, y } : {}),
    maximized: o['maximized'] === true
  }
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** How much of the window's top strip must be on a screen for it to be reachable. */
const GRIP = 80

/** A remembered place no screen shows any more (a monitor unplugged) is dropped: the system places the window. */
export function onScreen(bounds: ViewerBounds, displays: Rect[]): ViewerBounds {
  if (bounds.x === undefined || bounds.y === undefined) return bounds
  const { x, y } = bounds
  const seen = displays.some(
    (d) => x + bounds.width - GRIP >= d.x && x + GRIP <= d.x + d.width && y >= d.y && y + GRIP <= d.y + d.height
  )
  if (seen) return bounds
  return { width: bounds.width, height: bounds.height, maximized: bounds.maximized }
}

export function loadViewerBounds(dir: string): ViewerBounds {
  try {
    return sanitizeViewerBounds(JSON.parse(readFileSync(join(dir, VIEWER_BOUNDS_FILE), 'utf8')))
  } catch {
    return defaultViewerBounds()
  }
}

export function saveViewerBounds(dir: string, bounds: ViewerBounds): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, VIEWER_BOUNDS_FILE), JSON.stringify(sanitizeViewerBounds(bounds), null, 2), 'utf8')
}
