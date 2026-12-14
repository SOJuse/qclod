import { describe, expect, test } from 'vitest'
import { HIGHLIGHT_START, highlight, highlightLine, type Token, type TokenKind } from '@renderer/markdown/highlight'

/** Highlights and checks that every line's tokens put together are the line itself. */
function hl(code: string, language = ''): Token[][] {
  const lines = highlight(code, language)
  const source = code.split('\n')
  expect(lines).toHaveLength(source.length)
  lines.forEach((tokens, at) => expect(tokens.map((t) => t.text).join('')).toBe(source[at]))
  return lines
}

function kinds(tokens: Token[]): TokenKind[] {
  return tokens.map((t) => t.kind)
}

function has(tokens: Token[], kind: TokenKind, text?: string): boolean {
  return tokens.some((t) => t.kind === kind && (text === undefined || t.text === text))
}

describe('highlight: без языка и с незнакомым языком', () => {
  test('без языка решётка не комментарий: цвет, заголовок Markdown, препроцессор', () => {
    for (const line of ['color: #fff;', '# Заголовок', '#include <stdio.h>', 'a // b']) {
      expect(has(hl(line)[0]!, 'comment')).toBe(false)
    }
  })

  test('без языка апостроф не открывает строку', () => {
    const [line] = hl("don't stop, it isn't over")
    expect(has(line!, 'string')).toBe(false)
  })

  test('без языка слова не красятся как ключевые и типы', () => {
    const [line] = hl('This is for use in the type')
    expect(kinds(line!)).toEqual(['plain'])
  })

  test('без языка закрытая строка в двойных кавычках и число остаются', () => {
    const [line] = hl('port "8080" is 42')
    expect(has(line!, 'string', '"8080"')).toBe(true)
    expect(has(line!, 'number', '42')).toBe(true)
  })

  test('без языка незакрытая двойная кавычка — просто кавычка', () => {
    expect(has(hl('рост 5" и больше')[0]!, 'string')).toBe(false)
  })

  test('markdown, diff и text — тот же простой режим', () => {
    for (const language of ['markdown', 'md', 'diff', 'text']) {
      expect(has(hl("# don't", language)[0]!, 'comment')).toBe(false)
      expect(has(hl("# don't", language)[0]!, 'string')).toBe(false)
    }
  })

  test('незнакомый язык: ключевые слова есть, комментарии не угадываются', () => {
    const [line] = hl('if x # y // z', 'brainfudge')
    expect(has(line!, 'keyword', 'if')).toBe(true)
    expect(has(line!, 'comment')).toBe(false)
  })
})

describe('highlight: си-подобные', () => {
  test('// и /* */ — комментарии, решётка — нет', () => {
    const [a, b] = hl('const x = 1 // счёт\nlet y = /* тут */ 2', 'ts')
    expect(a!.at(-1)).toEqual({ kind: 'comment', text: '// счёт' })
    expect(has(b!, 'comment', '/* тут */')).toBe(true)
    expect(has(b!, 'number', '2')).toBe(true)
    expect(has(hl('const c = x #y', 'ts')[0]!, 'comment')).toBe(false)
  })

  test('блочный комментарий тянется через строки и кончается', () => {
    const lines = hl('a /* раз\nдва\nтри */ const b = 1', 'js')
    expect(lines[0]!.at(-1)).toEqual({ kind: 'comment', text: '/* раз' })
    expect(lines[1]).toEqual([{ kind: 'comment', text: 'два' }])
    expect(lines[2]![0]).toEqual({ kind: 'comment', text: 'три */' })
    expect(has(lines[2]!, 'keyword', 'const')).toBe(true)
  })

  test('шаблонная строка JS тянется через строки', () => {
    const lines = hl('const s = `раз\nconst два // не комментарий\n` + x // хвост', 'typescript')
    expect(lines[1]).toEqual([{ kind: 'string', text: 'const два // не комментарий' }])
    expect(lines[2]![0]).toEqual({ kind: 'string', text: '`' })
    expect(lines[2]!.at(-1)!.kind).toBe('comment')
  })

  test('экранированная обратная кавычка шаблон не закрывает', () => {
    const lines = hl('`a \\` b\nc`', 'js')
    expect(lines[1]).toEqual([{ kind: 'string', text: 'c`' }])
  })

  test('незакрытый апостроф в JS — не строка до конца строки', () => {
    const [line] = hl("// don't\nit's = 1", 'js').slice(1)
    expect(has(line!, 'string')).toBe(false)
    expect(has(line!, 'number', '1')).toBe(true)
  })

  test('строки в одинарных и двойных кавычках с экранированием', () => {
    const [line] = hl(`f('a\\'b', "c\\"d") // x`, 'js')
    expect(has(line!, 'string', "'a\\'b'")).toBe(true)
    expect(has(line!, 'string', '"c\\"d"')).toBe(true)
    expect(line!.at(-1)!.kind).toBe('comment')
  })

  test('время жизни Rust не открывает строку, символьный литерал — строка', () => {
    const [a, b] = hl("fn f<'a>(x: &'a str) -> &'a str { x } // ок\nlet c = 'x'; let n = '\\n';", 'rust')
    expect(has(a!, 'string')).toBe(false)
    expect(has(a!, 'keyword', 'fn')).toBe(true)
    expect(a!.at(-1)!.kind).toBe('comment')
    expect(has(b!, 'string', "'x'")).toBe(true)
    expect(has(b!, 'string', "'\\n'")).toBe(true)
  })

  test('препроцессор C — директива, а не комментарий', () => {
    const [a, b] = hl('#include <stdio.h>\n  #define N 10 // размер', 'c')
    expect(a![0]).toEqual({ kind: 'keyword', text: '#include' })
    expect(has(a!, 'comment')).toBe(false)
    expect(has(b!, 'keyword', '#define')).toBe(true)
    expect(has(b!, 'number', '10')).toBe(true)
    expect(b!.at(-1)!.kind).toBe('comment')
  })

  test('сырая строка Go тянется через строки, обратная черта её не экранирует', () => {
    const lines = hl('s := `a\\`\nx := 1 // да\nq := `раз\nдва`', 'go')
    expect(has(lines[0]!, 'string', '`a\\`')).toBe(true)
    expect(lines[1]!.at(-1)!.kind).toBe('comment')
    expect(lines[3]).toEqual([{ kind: 'string', text: 'два`' }])
  })
})

describe('highlight: Python, оболочки, данные', () => {
  test('тройные кавычки Python тянутся через строки, обоих видов', () => {
    const lines = hl('def f():\n    """Док\n    # не комментарий\n    """\n    return 1  # да', 'python')
    expect(lines[1]!.at(-1)).toEqual({ kind: 'string', text: '"""Док' })
    expect(lines[2]).toEqual([{ kind: 'string', text: '    # не комментарий' }])
    expect(lines[3]).toEqual([{ kind: 'string', text: '    """' }])
    expect(lines[4]!.at(-1)!.kind).toBe('comment')
    const single = hl("x = '''a\nb''' + 1", 'py')
    expect(single[1]![0]).toEqual({ kind: 'string', text: "b'''" })
    expect(has(single[1]!, 'number', '1')).toBe(true)
  })

  test('в Python // — деление, а не комментарий', () => {
    expect(has(hl('x = a // b', 'python')[0]!, 'comment')).toBe(false)
  })

  test('в bash решётка — комментарий только в начале или после пробела', () => {
    expect(hl('# заметка', 'bash')[0]).toEqual([{ kind: 'comment', text: '# заметка' }])
    expect(hl('ls -la # список', 'sh')[0]!.at(-1)).toEqual({ kind: 'comment', text: '# список' })
    expect(has(hl('echo $# ${#arr[@]} a#b', 'bash')[0]!, 'comment')).toBe(false)
  })

  test('PowerShell: решётка, <# #> через строки, обратная черта в пути не экранирует кавычку', () => {
    const lines = hl('<# раз\nдва #> Get-Item "C:\\tmp\\" # путь', 'powershell')
    expect(lines[0]).toEqual([{ kind: 'comment', text: '<# раз' }])
    expect(lines[1]![0]).toEqual({ kind: 'comment', text: 'два #>' })
    expect(has(lines[1]!, 'string', '"C:\\tmp\\"')).toBe(true)
    expect(lines[1]!.at(-1)).toEqual({ kind: 'comment', text: '# путь' })
  })

  test('CSS: цвет не комментарий, // не комментарий, /* */ — комментарий через строки', () => {
    const lines = hl('a { color: #fff; background: url(http://x.y/z.png); }\n/* раз\nдва */ b { top: 0 }', 'css')
    expect(has(lines[0]!, 'comment')).toBe(false)
    expect(lines[1]).toEqual([{ kind: 'comment', text: '/* раз' }])
    expect(lines[2]![0]).toEqual({ kind: 'comment', text: 'два */' })
  })

  test('SCSS: // — комментарий, но не в адресе', () => {
    expect(hl('$a: 1; // да', 'scss')[0]!.at(-1)!.kind).toBe('comment')
    expect(has(hl('background: url(http://x.y/z.png);', 'scss')[0]!, 'comment')).toBe(false)
  })

  test('HTML: <!-- --> через строки, // и апостроф в тексте ничего не значат', () => {
    const lines = hl('<a href="http://x.y">don\'t</a> <!-- раз\nдва --> <b class="c">', 'html')
    expect(has(lines[0]!, 'string', '"http://x.y"')).toBe(true)
    expect(lines[0]!.at(-1)).toEqual({ kind: 'comment', text: '<!-- раз' })
    expect(lines[0]!.filter((t) => t.kind === 'comment')).toHaveLength(1)
    expect(lines[1]![0]).toEqual({ kind: 'comment', text: 'два -->' })
    expect(has(lines[1]!, 'string', '"c"')).toBe(true)
  })

  test('JSON без комментариев; JSONC с ними', () => {
    const [line] = hl('{"a": "http://x", "b": true, "c": 1.5}', 'json')
    expect(has(line!, 'comment')).toBe(false)
    expect(has(line!, 'keyword', 'true')).toBe(true)
    expect(has(line!, 'number', '1.5')).toBe(true)
    expect(has(hl('{"a": 1} // x', 'json')[0]!, 'comment')).toBe(false)
    expect(hl('{"a": 1} // x', 'jsonc')[0]!.at(-1)!.kind).toBe('comment')
  })

  test('SQL: -- и /* */, строки в одинарных кавычках, слова в любом регистре', () => {
    const [a, b] = hl("SELECT name FROM t WHERE x = 'it''s' -- хвост\nselect /* a */ 1", 'sql')
    expect(has(a!, 'keyword', 'SELECT')).toBe(true)
    expect(has(a!, 'string', "'it'")).toBe(true)
    expect(a!.at(-1)).toEqual({ kind: 'comment', text: '-- хвост' })
    expect(has(b!, 'keyword', 'select')).toBe(true)
    expect(has(b!, 'comment', '/* a */')).toBe(true)
  })

  test('YAML: решётка — комментарий, слова в значении не ключевые', () => {
    const [line] = hl('name: use this for import # да', 'yaml')
    expect(has(line!, 'keyword')).toBe(false)
    expect(line!.at(-1)).toEqual({ kind: 'comment', text: '# да' })
    expect(has(hl('on: true', 'yml')[0]!, 'keyword', 'true')).toBe(true)
  })

  test('Lua и Haskell: -- и свои блочные комментарии', () => {
    const lua = hl('x = 1 -- да\n--[[ раз\nдва ]] y = 2', 'lua')
    expect(lua[0]!.at(-1)!.kind).toBe('comment')
    expect(lua[1]).toEqual([{ kind: 'comment', text: '--[[ раз' }])
    expect(has(lua[2]!, 'number', '2')).toBe(true)
    const hs = hl('{- раз\nдва -} x = 1 -- да', 'haskell')
    expect(hs[1]![0]).toEqual({ kind: 'comment', text: 'два -}' })
    expect(hs[1]!.at(-1)!.kind).toBe('comment')
  })
})

describe('highlight: состояние и скорость', () => {
  test('незакрытое в конце красится до конца: агент ещё пишет', () => {
    const lines = hl('x = 1\n/* начало\nещё\n', 'ts')
    expect(lines[1]).toEqual([{ kind: 'comment', text: '/* начало' }])
    expect(lines[2]).toEqual([{ kind: 'comment', text: 'ещё' }])
    expect(lines[3]).toEqual([])
  })

  test('highlightLine несёт состояние от строки к строке', () => {
    const first = highlightLine('a /* b', 'ts')
    expect(first.state).not.toBe(HIGHLIGHT_START)
    const second = highlightLine('still', 'ts', first.state)
    expect(second.tokens).toEqual([{ kind: 'comment', text: 'still' }])
    const third = highlightLine('end */ 1', 'ts', second.state)
    expect(third.state).toBe(HIGHLIGHT_START)
    expect(has(third.tokens, 'number', '1')).toBe(true)
    // A state the language has no construct for is read as code.
    expect(highlightLine('x', '', 7)).toEqual({ tokens: [{ kind: 'plain', text: 'x' }], state: HIGHLIGHT_START })
  })

  test('растущий блок даёт то же, что и разбор с нуля', () => {
    const whole = ['const a = `раз', 'два` // x', '/* c', 'd */ let e = 1', "f('g')", 'return e'].join('\n')
    for (let end = 1; end <= whole.length; end++) hl(whole.slice(0, end), 'ts')
    const grown = hl(whole, 'ts')
    // The same text under another language shares nothing with it.
    expect(hl(whole, 'python')).not.toEqual(grown)
    expect(hl(whole + '\nlet z', 'ts').slice(0, 6)).toEqual(grown)
    expect(grown[1]![0]).toEqual({ kind: 'string', text: 'два`' })
    expect(grown[3]![0]).toEqual({ kind: 'comment', text: 'd */' })
  })

  test('правка в середине после разбора не берёт старые строки', () => {
    hl('a = 1\n/* b\nc */\nd = 2', 'js')
    const lines = hl('a = 1\n// b\nc */\nd = 2', 'js')
    expect(has(lines[2]!, 'comment')).toBe(false)
  })

  test('очень длинная строка — один простой кусок, состояние идёт дальше', () => {
    const long = 'x = 1; '.repeat(1000)
    const lines = hl(`/* a\n${long}\nb */ 1`, 'js')
    expect(lines[1]).toEqual([{ kind: 'plain', text: long }])
    expect(lines[2]![0]).toEqual({ kind: 'comment', text: 'b */' })
  })

  test('большой текст разбирается быстро', () => {
    const began = performance.now()
    highlight('a'.repeat(200_000) + ' "' + 'b'.repeat(200_000), 'ts')
    highlight("it's ".repeat(900) + '\n' + '/* '.repeat(1500) + '\n' + '"\\'.repeat(2000), 'ts')
    const many = Array.from({ length: 20_000 }, (_, n) => `const v${n} = f("s", ${n}) // n`).join('\n')
    expect(highlight(many, 'ts')).toHaveLength(20_000)
    expect(performance.now() - began).toBeLessThan(3000)
  })

  test('пустой код и пустые строки', () => {
    expect(highlight('')).toEqual([[]])
    expect(hl('a\n\nb', 'ts')[1]).toEqual([])
  })
})
