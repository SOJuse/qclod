import { defineConfig } from '@playwright/test'
import { resolve, join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

// Every e2e run talks to the fake SDK, never the real agent (Global Constraints).
process.env['QCLOD_FAKE_SDK'] = resolve(__dirname, 'tests/fixtures/fake-sdk/index.mjs')

// A throwaway profile per run: tabs and settings never leak between runs or
// into the developer's real Qclod profile.
process.env['QCLOD_HEADLESS'] = '1'
// The window opens off screen and never takes focus, so the machine stays
// usable while the suite runs (src/main/window.ts). On every system, a Mac
// too: macOS gives an off-screen window back to the screen, so there the run
// is visible — but the flag is more than a position. It is also what keeps a
// run from raising a native dialog (which would hang it), a notification, a
// keep-awake hold or the window itself (src/main/index.ts: every `offScreen`),
// and helpers/launch.ts has always set it on a Mac. This file used to leave it
// unset there, so specs that start Electron themselves ran differently from
// the ones that go through launchQclod. mac.spec.ts, which is about the real
// window, turns it off for itself.
process.env['QCLOD_E2E_INVISIBLE'] = '1'
// The runner makes it once; its workers load this file again and inherit the
// runner's environment, so they use the same folder. globalTeardown deletes it
// when the run ends (Ruling M2).
process.env['QCLOD_E2E_PROFILE'] ??= mkdtempSync(join(tmpdir(), 'qclod-e2e-'))
process.env['QCLOD_USER_DATA'] = process.env['QCLOD_E2E_PROFILE']
// Claude Code's own folder (transcripts, commands, settings) is a throwaway one
// too: no spec reads or writes the owner's real ~/.claude. A spec that needs
// transcripts passes its own CLAUDE_CONFIG_DIR per launch.
process.env['QCLOD_E2E_CLAUDE_CONFIG'] ??= mkdtempSync(join(tmpdir(), 'qclod-e2e-claude-'))
process.env['CLAUDE_CONFIG_DIR'] = process.env['QCLOD_E2E_CLAUDE_CONFIG']


// The real `claude auth status` is never asked in e2e: by default the agent
// counts as logged in. A spec overrides it per launch through `env`.
process.env['QCLOD_FAKE_AUTH'] ??= '{"sequence":["in"]}'

const CI = !!process.env['CI']
const VISUAL = /visual\.spec\.ts$/
// Pixel baselines, one folder per system they were drawn on (docs/DEVELOPMENT.md):
//   win32/, darwin/     the real window on that system (project `visual`)
//   win32-as-darwin/    the Mac's look on Windows, through QCLOD_LOOK_PLATFORM
//                       (project `visual-mac-look`; not on a Mac, which has the real one)
const SHOTS = '{testDir}/__screenshots__'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45000,
  expect: {
    timeout: 10000,
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      // One image pixel per CSS pixel, whatever the display's scale is.
      scale: 'css',
      // Small, not zero: text edges differ by a shade between two machines of one system.
      maxDiffPixelRatio: 0.01,
      threshold: 0.2
    }
  },
  fullyParallel: false,
  workers: 1,
  // On CI a failed test gets one more try, and that try is the recorded one
  // (helpers/launch.ts: trace.zip and retry-last.png in the test's folder).
  retries: CI ? 1 : 0,
  forbidOnly: CI,
  reporter: [['list']],
  globalTeardown: './tests/e2e/helpers/globalTeardown.ts',
  outputDir: './tests/.artifacts',
  projects: [
    { name: 'e2e', testIgnore: VISUAL },
    { name: 'visual', testMatch: VISUAL, snapshotPathTemplate: `${SHOTS}/{platform}/{arg}{ext}` },
    ...(process.platform === 'darwin'
      ? []
      : [
          {
            name: 'visual-mac-look',
            testMatch: VISUAL,
            grep: /@mac-look/,
            snapshotPathTemplate: `${SHOTS}/{platform}-as-darwin/{arg}{ext}`
          }
        ])
  ]
})
