// `npm run dev:mac` / `npm run dev:win`: the app in dev with the window told it
// runs on the other system (QCLOD_LOOK_PLATFORM, src/preload/index.ts), so its
// look — title bar, key labels, CSS under [data-platform] — can be seen without
// that machine. Only the look: the main process stays this system's. A release
// build has no such seam.
//   node scripts/dev-look.mjs darwin|win32 [electron-vite dev arguments]
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const [look, ...rest] = process.argv.slice(2)
if (look !== 'darwin' && look !== 'win32') {
  console.error('какой вид показать: node scripts/dev-look.mjs darwin|win32')
  process.exit(1)
}

const require = createRequire(import.meta.url)
const bin = join(dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js')
const child = spawn(process.execPath, [bin, 'dev', ...rest], {
  stdio: 'inherit',
  env: { ...process.env, QCLOD_LOOK_PLATFORM: look }
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
