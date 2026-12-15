import { test } from '@playwright/test'

/**
 * Platform marks for e2e. Every use is listed in docs/DEVELOPMENT.md
 * («Тесты, которые идут не везде») — add the line there with the mark, and
 * remove both when the test learns the other system.
 *
 * Called at the top of a spec file they cover every test in it; called first
 * thing inside a test, that test only.
 */

/** The test exists for one system only: skipped, with the reason, on the other. */
export function onlyOn(platform: 'win32' | 'darwin', reason: string): void {
  test.skip(process.platform !== platform, reason)
}

/**
 * The test needs what a CI runner does not have (a 1180-wide screen, a sound
 * device, a temp path with no short or linked form): skipped there, run on a
 * person's machine. `platform` narrows it to one runner.
 */
export function skipOnCi(reason: string, platform?: 'win32' | 'darwin'): void {
  test.skip(!!process.env['CI'] && (platform === undefined || process.platform === platform), `CI: ${reason}`)
}
