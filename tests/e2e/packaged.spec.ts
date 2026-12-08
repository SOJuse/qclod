import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const exe = process.env['QCLOD_PACKAGED_EXE']

/**
 * Runs the real packaged build rather than `electron .`, which is the only way
 * to catch problems that exist only after packaging: files missing from the
 * asar, and the SDK's own files being unreachable inside it.
 *
 * It needs the fake SDK, so it runs against the e2e package, not the release
 * one (a release build has no test seams):
 *   npm run dist:e2e
 *   QCLOD_PACKAGED_EXE=dist-e2e/win-unpacked/Qclod.exe npx playwright test packaged
 *
 * Task 16 extends this to a full round trip (send a message, read the ribbon)
 * once packaging is settled for the SDK.
 */
test.skip(!exe, 'задать QCLOD_PACKAGED_EXE, чтобы проверить собранное приложение')

test('собранное приложение запускается и поднимает мост', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'qclod-packaged-'))
  const app = await electron.launch({
    executablePath: exe,
    args: [],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      QCLOD_HEADLESS: '1',
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({
        steps: [],
        nextTurn: [{ kind: 'text', text: 'собрано' }]
      })
    } as Record<string, string>
  })

  try {
    const win = await app.firstWindow()
    await win.locator('[data-testid="composer-input"]').waitFor({ timeout: 30000 })

    const version = await win.evaluate(() =>
      (window as never as { qclod: { appVersion(): Promise<string> } }).qclod.appVersion()
    )
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
  } finally {
    await app.close().catch(() => undefined)
    rmSync(profile, { recursive: true, force: true })
  }
})

/**
 * The local terminal from the package: node-pty out of asar, and on a Mac its
 * spawn-helper executable and signed (1.0.3: «posix_spawnp failed»). The
 * user's own shell ($SHELL -l), not the e2e /bin/sh seam.
 */
test('собранное приложение открывает локальный терминал', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'qclod-packaged-'))
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    QCLOD_USER_DATA: profile,
    QCLOD_HEADLESS: '1',
    QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({ steps: [], nextTurn: [{ kind: 'text', text: 'ok' }] })
  }
  delete env['QCLOD_E2E_TERMINAL']
  const app = await electron.launch({ executablePath: exe, args: [], env })
  const win = await app.firstWindow()
  try {
    await win.locator('[data-testid="composer-input"]').waitFor({ timeout: 30000 })
    await win.locator('[data-testid="open-terminal"]').click()
    const drawer = win.locator('[data-testid="terminal-drawer"]')
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('.xterm-helper-textarea')).toBeFocused({ timeout: 15000 })
    // On a Mac the shell does the sum, so the text is its output, not the echoed line.
    const posix = process.platform !== 'win32'
    await win.keyboard.type(posix ? 'echo qclod-ok-$((6*7))\r' : 'echo qclod-ok\r')
    await expect(drawer).toContainText(posix ? 'qclod-ok-42' : 'qclod-ok', { timeout: 30000 })
    await expect(drawer).not.toContainText('posix_spawnp')
  } finally {
    await win.screenshot({ path: join('tests', '.artifacts', 'packaged-terminal-last.png') }).catch(() => undefined)
    await app.close().catch(() => undefined)
    rmSync(profile, { recursive: true, force: true })
  }
})

/**
 * The native voice engine out of asar: the voice process loads
 * sherpa-onnx-node with its own onnxruntime.dll and makes a Silero VAD.
 *   QCLOD_VOICE_SELFTEST=C:\dev\qclod-voice-proto\models\silero_vad.onnx
 */
test('собранное приложение грузит голосовой движок', async () => {
  test.skip(!process.env['QCLOD_VOICE_SELFTEST'], 'задать QCLOD_VOICE_SELFTEST — путь к silero_vad.onnx')
  const profile = mkdtempSync(join(tmpdir(), 'qclod-packaged-'))
  const app = await electron.launch({
    executablePath: exe,
    args: [],
    env: { ...process.env, QCLOD_USER_DATA: profile, QCLOD_HEADLESS: '1' } as Record<string, string>
  })
  try {
    await app.firstWindow()
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __qclodVoiceSelftest?: unknown }).__qclodVoiceSelftest), {
        timeout: 30000
      })
      .toEqual({ ok: true })
  } finally {
    await app.close().catch(() => undefined)
    rmSync(profile, { recursive: true, force: true })
  }
})
