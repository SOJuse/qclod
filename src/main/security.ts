import { fileURLToPath, pathToFileURL } from 'node:url'
import { normalize } from 'node:path'

const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:'])

/**
 * Only ever hand plain web URLs to the OS. A renderer-supplied string can name
 * any registered protocol handler, and `shell.openExternal` would launch it.
 */
export function isSafeExternalUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return EXTERNAL_PROTOCOLS.has(parsed.protocol)
}

/**
 * 1.1.0: «Просмотр» — the one place a web page is shown. Its pages live in a
 * session partition of their own, sandboxed and with no preload, so the
 * app-wide navigation guard below is not theirs: this rule is.
 */
export const VIEWER_PARTITION = 'persist:qclod-browser'

/** What a frame inside a page may be given besides the web: inline documents, never a file or a handler. */
const VIEWER_FRAME_PROTOCOLS = new Set(['https:', 'http:', 'about:', 'blob:', 'data:'])

/**
 * May a page of «Просмотр» navigate there? The page itself — http(s) only;
 * a frame in it — also about:blank/srcdoc, blob: and data:. Never file:,
 * javascript: or a registered protocol handler.
 */
export function mayViewerNavigate(url: string, isMainFrame: boolean): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return (isMainFrame ? EXTERNAL_PROTOCOLS : VIEWER_FRAME_PROTOCOLS).has(parsed.protocol)
}

/** What a page of «Просмотр» may be granted: writing to the clipboard («Copy» buttons), nothing else. */
export function viewerPermission(permission: string): boolean {
  return permission === 'clipboard-sanitized-write'
}

function samePath(a: string, b: string): boolean {
  return normalize(a).toLowerCase() === normalize(b).toLowerCase()
}

/**
 * Decides whether the window may navigate to a URL. Compares structurally
 * rather than by string prefix: a prefix test lets `http://localhost:5173.evil.com`
 * and `file://remote-host/<our path>` through.
 *
 * @param devServerUrl ELECTRON_RENDERER_URL when running from the dev server.
 * @param appFilePaths absolute paths of the packaged pages the window may show (the app and the fallback page).
 */
export function makeNavigationGuard(
  devServerUrl: string | undefined,
  appFilePaths: string[]
): (url: string) => boolean {
  const expectedOrigin = devServerUrl ? safeOrigin(devServerUrl) : undefined
  const expectedFiles = appFilePaths.map((p) => fileURLToPath(pathToFileURL(p)))

  return (url: string): boolean => {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      return false
    }

    if (expectedOrigin !== undefined) {
      return target.origin === expectedOrigin
    }

    // `host` must be empty: a non-empty host makes this a UNC path pointing at
    // another machine, which would load a remote page with our preload attached.
    if (target.protocol !== 'file:' || target.host !== '') return false
    try {
      const file = fileURLToPath(target)
      return expectedFiles.some((expected) => samePath(file, expected))
    } catch {
      return false
    }
  }
}

function safeOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

