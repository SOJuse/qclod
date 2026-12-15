import { describe, expect, test } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const SRC = resolve(__dirname, '../../src')

/**
 * Direct `process.platform` reads in src/ today. The number may only go down.
 *
 * To lower it: give the function a `platform` parameter (defaulting to
 * `process.platform` at the one call site in main/index.ts) or use the helpers
 * of src/shared/platform.ts, cover the branch with a test that passes both
 * platforms (tests/unit/platform.ts `withPlatform` for what cannot take a
 * parameter), then put the new, smaller number here.
 */
const MAX_DIRECT_READS = 60

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') ? [path] : []
  })
}

/** Reads in code, not mentions in comments. */
function directReads(code: string): number {
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return (bare.match(/\bprocess\.platform\b/g) ?? []).length
}

describe('храповик платформенного кода', () => {
  test('счётчик видит чтения и не видит комментарии', () => {
    expect(directReads("if (process.platform === 'darwin') x()\n// process.platform here\n/** `process.platform` */")).toBe(1)
  })

  test('прямых чтений process.platform в src/ не становится больше', () => {
    const perFile = sources(SRC)
      .map((file) => ({ file: `src/${relative(SRC, file).split(sep).join('/')}`, n: directReads(readFileSync(file, 'utf8')) }))
      .filter((f) => f.n > 0)
    const total = perFile.reduce((sum, f) => sum + f.n, 0)
    const list = perFile.map((f) => `${f.file}: ${f.n}`).join('\n')
    expect(
      total,
      `новое чтение process.platform: передайте платформу параметром или возьмите src/shared/platform.ts.\n${list}`
    ).toBeLessThanOrEqual(MAX_DIRECT_READS)
  })
})
