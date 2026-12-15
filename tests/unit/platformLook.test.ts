import { describe, expect, test } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import {
  isMac,
  isWindows,
  modKeyCombo,
  modKeyLabel,
  resolveLookPlatform,
  toUiPlatform
} from '../../src/shared/platform'
// @ts-expect-error plain .mjs helper shared with scripts/check-release-seams.mjs
import { seamsIn } from '../../scripts/releaseSeams.mjs'

const SRC = resolve(__dirname, '../../src')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('платформа: общие помощники', () => {
  test('Mac и Windows различаются по имени платформы', () => {
    expect([isMac('darwin'), isMac('win32'), isMac('linux')]).toEqual([true, false, false])
    expect([isWindows('win32'), isWindows('darwin'), isWindows('linux')]).toEqual([true, false, false])
  })

  test('всё незнакомое окно считает Linux', () => {
    expect(toUiPlatform('win32')).toBe('win32')
    expect(toUiPlatform('darwin')).toBe('darwin')
    expect(toUiPlatform('freebsd')).toBe('linux')
  })

  test('главная клавиша: ⌘ на Mac, Ctrl на остальных', () => {
    expect(modKeyLabel('darwin')).toBe('⌘')
    expect(modKeyLabel('win32')).toBe('Ctrl')
    expect(modKeyCombo('darwin', 'K')).toBe('⌘K')
    expect(modKeyCombo('win32', 'K')).toBe('Ctrl+K')
    expect(modKeyCombo('linux', 'K')).toBe('Ctrl+K')
  })
})

describe('шов «вид другой системы» (QCLOD_LOOK_PLATFORM)', () => {
  test('darwin и win32 подменяют платформу окна в обе стороны', () => {
    expect(resolveLookPlatform('win32', 'darwin')).toBe('darwin')
    expect(resolveLookPlatform('darwin', 'win32')).toBe('win32')
  })

  test('без значения, с пустым и с опечаткой остаётся настоящая платформа', () => {
    for (const requested of [undefined, '', 'mac', 'Darwin', 'linux', '1']) {
      expect(resolveLookPlatform('win32', requested)).toBe('win32')
      expect(resolveLookPlatform('darwin', requested)).toBe('darwin')
    }
  })

  test('релизный путь: preload без флага сборки передаёт undefined, и переменная ничего не меняет', () => {
    // What the preload evaluates with __QCLOD_TEST_SEAMS__ = false, whatever the environment says.
    const requested = ((seams: boolean) => (seams ? 'darwin' : undefined))(false)
    expect(resolveLookPlatform('win32', requested)).toBe('win32')
  })

  test('переменную читает только preload и только за флагом сборки', () => {
    const readers = sources(SRC).filter((file) => readFileSync(file, 'utf8').includes('QCLOD_LOOK_PLATFORM'))
    expect(readers.map((f) => `src/${relative(SRC, f).split(sep).join('/')}`)).toEqual(['src/preload/index.ts'])
    const code = readFileSync(readers[0]!, 'utf8')
    // Read in place, as every seam is (src/main/buildFlags.d.ts): the release bundle loses the name.
    const reads = code.match(/process\.env\[['"]QCLOD_LOOK_PLATFORM['"]\]/g) ?? []
    expect(reads).toHaveLength(1)
    expect(code).toMatch(/__QCLOD_TEST_SEAMS__\s*\?\s*process\.env\['QCLOD_LOOK_PLATFORM'\]\s*:\s*undefined/)
  })

  test('проверка релизной сборки знает это имя', () => {
    expect(seamsIn("x = process.env['QCLOD_LOOK_PLATFORM'];")).toEqual(['QCLOD_LOOK_PLATFORM'])
  })
})
