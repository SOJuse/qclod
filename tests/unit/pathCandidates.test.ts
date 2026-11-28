import { describe, expect, test } from 'vitest'
import { findPathCandidates, splitLineSuffix } from '@shared/pathCandidates'

describe('findPathCandidates', () => {
  test('абсолютный путь с обратными и прямыми слешами', () => {
    expect(findPathCandidates('см. C:\\proj\\src\\a.ts и C:/x/y.md').map((c) => c.path)).toEqual([
      'C:\\proj\\src\\a.ts',
      'C:/x/y.md'
    ])
  })

  test('строка и колонка на конце', () => {
    expect(findPathCandidates('src/main/index.ts:42:7,')[0]).toMatchObject({
      path: 'src/main/index.ts',
      line: 42,
      column: 7
    })
  })

  test('text — то, что стоит в тексте, со строкой; start/end указывают на него', () => {
    const text = 'правил src/a.ts:3. И всё'
    const [c] = findPathCandidates(text)
    expect(c).toMatchObject({ text: 'src/a.ts:3', path: 'src/a.ts', line: 3 })
    expect(c!.column).toBeUndefined()
    expect(text.slice(c!.start, c!.end)).toBe('src/a.ts:3')
  })

  test('путь с пробелом и кириллицей в инлайн-коде', () => {
    expect(findPathCandidates('файл `C:\\Мои проекты\\план 1.md`')[0]!.path).toBe(
      'C:\\Мои проекты\\план 1.md'
    )
  })

  test('инлайн-код даёт один кандидат на весь спан, без обрывка «C:\\Мои»', () => {
    const text = 'файл `C:\\Мои проекты\\план 1.md:12` готов'
    const found = findPathCandidates(text)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ path: 'C:\\Мои проекты\\план 1.md', line: 12 })
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe('C:\\Мои проекты\\план 1.md:12')
  })

  test('инлайн-код с командой не съедает путь внутри', () => {
    expect(findPathCandidates('запустите `node scripts/run.mjs`').map((c) => c.path)).toEqual([
      'scripts/run.mjs'
    ])
  })

  test('абсолютный путь не дублируется правилом токенов', () => {
    expect(findPathCandidates('C:\\proj\\src\\a.ts')).toHaveLength(1)
  })

  test('имя файла с расширением без слеша — кандидат', () => {
    expect(findPathCandidates('откройте README.md и package.json.').map((c) => c.path)).toEqual([
      'README.md',
      'package.json'
    ])
  })

  test('кириллическое имя файла с расширением', () => {
    expect(findPathCandidates('в план.md').map((c) => c.path)).toEqual(['план.md'])
  })

  test('скобки и кавычки не входят в путь', () => {
    expect(findPathCandidates('(см. "src/a.ts") и «docs/b.md»').map((c) => c.path)).toEqual([
      'src/a.ts',
      'docs/b.md'
    ])
  })

  test('результат упорядочен по месту в тексте', () => {
    const found = findPathCandidates('a.ts потом `C:\\x y\\b.ts` потом C:\\c.ts')
    expect(found.map((c) => c.path)).toEqual(['a.ts', 'C:\\x y\\b.ts', 'C:\\c.ts'])
    const starts = found.map((c) => c.start)
    expect([...starts].sort((a, b) => a - b)).toEqual(starts)
  })

  test('не пути: URL, дробь, дата, версия', () => {
    expect(findPathCandidates('https://a.b/c 1/2 10.11.2026 v1.2')).toEqual([])
  })

  test('URL без пробела перед схемой и file:// — не пути', () => {
    expect(findPathCandidates('file:///C:/x.txt и ftp://h/x.txt')).toEqual([])
  })

  test('UNC и \\\\?\\ не кандидаты', () => {
    expect(findPathCandidates('\\\\server\\share\\x.txt \\\\?\\C:\\x.txt')).toEqual([])
  })

  test('UNC с прямыми слешами и в инлайн-коде — не кандидаты', () => {
    expect(findPathCandidates('//server/share/x.txt `\\\\server\\share\\a b.txt`')).toEqual([])
  })

  test('пустые сегменты — не путь', () => {
    expect(findPathCandidates('a//b.ts C:\\x\\\\y.ts')).toEqual([])
  })

  test('буква диска внутри слова — не начало пути', () => {
    expect(findPathCandidates('abC:\\x.ts')).toEqual([])
  })
})

describe('splitLineSuffix', () => {
  test('строка и колонка', () => {
    expect(splitLineSuffix('src/a.ts:3:9')).toEqual({ path: 'src/a.ts', line: 3, column: 9 })
  })
  test('только строка', () => {
    expect(splitLineSuffix('C:\\a.ts:3')).toEqual({ path: 'C:\\a.ts', line: 3 })
  })
  test('без суффикса', () => {
    expect(splitLineSuffix('C:\\a.ts')).toEqual({ path: 'C:\\a.ts' })
  })
})

describe('findPathCandidates: виды путей в тексте агента (1.0.3)', () => {
  const one = (text: string) => findPathCandidates(text).map(({ text: t, path, line, column }) => ({ t, path, line, column }))

  test('в `обратных кавычках`, с пробелами', () => {
    expect(one('открой `docs/мои заметки/план.md`')).toEqual([
      { t: 'docs/мои заметки/план.md', path: 'docs/мои заметки/план.md', line: undefined, column: undefined }
    ])
  })

  test('markdown-ссылка [текст](путь) и [текст](<путь с пробелами>)', () => {
    expect(one('см. [план](docs/план.md) и [заметки](<мои заметки/a.md>)').map((c) => c.path)).toEqual([
      'docs/план.md',
      'мои заметки/a.md'
    ])
    // The words of the link are not a path; an http address is not a file.
    expect(one('[README.md](https://example.com/README.md)')).toEqual([{ t: 'README.md', path: 'README.md', line: undefined, column: undefined }])
  })

  test('путь:строка:колонка и путь:строка', () => {
    expect(one('ошибка в src/a.ts:12:5, см. b.py:3')).toEqual([
      { t: 'src/a.ts:12:5', path: 'src/a.ts', line: 12, column: 5 },
      { t: 'b.py:3', path: 'b.py', line: 3, column: undefined }
    ])
  })

  test('путь#L10, #L10C2 и диапазон #L10-L20', () => {
    expect(one('src/a.ts#L10 и src/b.ts#L4C2 и c.md#L10-L20')).toEqual([
      { t: 'src/a.ts#L10', path: 'src/a.ts', line: 10, column: undefined },
      { t: 'src/b.ts#L4C2', path: 'src/b.ts', line: 4, column: 2 },
      { t: 'c.md#L10-L20', path: 'c.md', line: 10, column: undefined }
    ])
  })

  test('путь с пробелами в кавычках: "…", «…», и в одинарных — только если похоже на путь', () => {
    expect(one('файл "C:\\Мои проекты\\план 1.md" готов').map((c) => c.path)).toEqual(['C:\\Мои проекты\\план 1.md'])
    expect(one('создал «./мои заметки/план.md»').map((c) => c.path)).toEqual(['./мои заметки/план.md'])
    expect(one("лежит в './мои заметки/a.md'").map((c) => c.path)).toEqual(['./мои заметки/a.md'])
    // Quotes around words are not a path, and an apostrophe is no quote.
    expect(one('он сказал "сделай это" и it\'s done')).toEqual([])
  })

  test('относительные ./ и ../', () => {
    expect(one('./src/a.ts и ../other/b.md').map((c) => c.path)).toEqual(['./src/a.ts', '../other/b.md'])
  })

  test('Windows C:\… и C:/…', () => {
    expect(one('C:\\work\\a.ts:3 и C:/work/b.md#L2').map((c) => [c.path, c.line])).toEqual([
      ['C:\\work\\a.ts', 3],
      ['C:/work/b.md', 2]
    ])
  })

  test('~/… и ~\…', () => {
    expect(one('см. ~/notes/план.md и ~\\docs\\a.txt').map((c) => c.path)).toEqual(['~/notes/план.md', '~\\docs\\a.txt'])
  })
})
