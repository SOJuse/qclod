import { describe, expect, test } from 'vitest'
import { join } from 'node:path'
import { makeSpawnHelperExecutable, type HelperFs } from '../../src/main/ssh/terminal'

/** A file system of modes; chmod records what it changed. */
function fakeFs(files: Record<string, number>, readOnly = false): HelperFs & { chmods: string[] } {
  const chmods: string[] = []
  return {
    chmods,
    existsSync: (p) => p in files,
    statSync: (p) => ({ mode: files[p] ?? 0 }),
    chmodSync: (p, mode) => {
      if (readOnly) throw new Error('EROFS')
      files[p] = mode
      chmods.push(p)
    }
  }
}

describe('spawn-helper node-pty (posix_spawnp failed на Mac)', () => {
  const root = join('/Applications/Qclod.app/Contents/Resources', 'app.asar', 'node_modules', 'node-pty')
  const unpacked = join('/Applications/Qclod.app/Contents/Resources', 'app.asar.unpacked', 'node_modules', 'node-pty')
  const entry = join(root, 'lib', 'index.js')

  test('без бита исполнения — chmod 755, путь вне asar', () => {
    const arm = join(unpacked, 'prebuilds', 'darwin-arm64', 'spawn-helper')
    const fs = fakeFs({ [arm]: 0o100644 })
    expect(makeSpawnHelperExecutable(entry, fs, 'darwin')).toEqual([arm])
    expect(fs.statSync(arm).mode).toBe(0o755)
  })

  test('уже исполняемый и отсутствующие не трогаются', () => {
    const arm = join(unpacked, 'prebuilds', 'darwin-arm64', 'spawn-helper')
    const fs = fakeFs({ [arm]: 0o100755 })
    expect(makeSpawnHelperExecutable(entry, fs, 'darwin')).toEqual([])
    expect(fs.chmods).toEqual([])
  })

  test('только для чтения — без исключения', () => {
    const rel = join(unpacked, 'build', 'Release', 'spawn-helper')
    expect(makeSpawnHelperExecutable(entry, fakeFs({ [rel]: 0o644 }, true), 'darwin')).toEqual([])
  })

  test('Windows — ничего', () => {
    const arm = join(unpacked, 'prebuilds', 'darwin-arm64', 'spawn-helper')
    const fs = fakeFs({ [arm]: 0o644 })
    expect(makeSpawnHelperExecutable(entry, fs, 'win32')).toEqual([])
  })

  test('вне asar (разработка) — путь как есть', () => {
    const dev = join('/src/qclod/node_modules/node-pty')
    const x64 = join(dev, 'prebuilds', 'darwin-x64', 'spawn-helper')
    const fs = fakeFs({ [x64]: 0o644 })
    expect(makeSpawnHelperExecutable(join(dev, 'lib', 'index.js'), fs, 'linux')).toEqual([x64])
  })
})
