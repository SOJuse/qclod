/**
 * The one place that names the systems Qclod runs on. Pure: every helper takes
 * the platform as an argument, so a test passes either one and no code here
 * reads `process.platform`. New platform branches go through these (and, in
 * CSS, through `[data-platform]`); tests/unit/platformRatchet.test.ts keeps the
 * number of direct `process.platform` reads in src/ from growing.
 */
export type UiPlatform = 'win32' | 'darwin' | 'linux'

export function isMac(platform: string): boolean {
  return platform === 'darwin'
}

export function isWindows(platform: string): boolean {
  return platform === 'win32'
}

/** Anything else is treated as Linux, as the window does. */
export function toUiPlatform(platform: string): UiPlatform {
  return platform === 'win32' || platform === 'darwin' ? platform : 'linux'
}

/** The main modifier as a person reads it: «⌘» on a Mac, «Ctrl» elsewhere. */
export function modKeyLabel(platform: string): string {
  return isMac(platform) ? '⌘' : 'Ctrl'
}

/** «⌘K» on a Mac, «Ctrl+K» elsewhere. */
export function modKeyCombo(platform: string, key: string): string {
  return isMac(platform) ? `⌘${key}` : `Ctrl+${key}`
}

/**
 * The platform the window is told it runs on. `requested` is the value of the
 * look seam (dev and e2e builds only; the preload passes `undefined` in a
 * release build): `darwin` or `win32` shows that system's look on the other
 * one. Anything else — unset, empty, a typo — is the real platform.
 */
export function resolveLookPlatform(real: string, requested: string | undefined): UiPlatform {
  if (requested === 'darwin' || requested === 'win32') return requested
  return toUiPlatform(real)
}
