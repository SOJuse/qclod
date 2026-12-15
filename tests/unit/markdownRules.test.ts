import { describe, expect, test } from 'vitest'
import { parseInline, parseMarkdown, type Block, type Span } from '@renderer/markdown/parse'
import { linkTarget } from '@renderer/markdown/docLinks'

// What is covered of CommonMark/GFM is said test by test. Left out on purpose:
// setext headings, indented code, reference links, raw HTML (always text).

type Of<K extends Block['kind']> = Extract<Block, { kind: K }>

function plain(spans: Span[]): string {
  return spans
    .map((s) =>
      s.kind === 'text' || s.kind === 'code' ? s.text : s.kind === 'break' ? '\n' : s.kind === 'image' ? s.alt : plain(s.spans)
    )
    .join('')
}

function para(block: Block | undefined): Span[] {
  expect(block?.kind).toBe('paragraph')
  return (block as Of<'paragraph'>).spans
}

describe('обратная косая черта', () => {
  test('путь Windows в тексте остаётся целым', () => {
    expect(parseInline('лежит в C:\\Users\\x\\file.ts')).toEqual([{ kind: 'text', text: 'лежит в C:\\Users\\x\\file.ts' }])
  })

  test('перед буквой и цифрой черта — просто черта', () => {
    expect(plain(parseInline('a\\b \\1 \\я'))).toBe('a\\b \\1 \\я')
  })

  test('экранируется только знак препинания ASCII', () => {
    expect(plain(parseInline('\\# \\[x\\] \\_a\\_ \\`код\\` 1\\. раз'))).toBe('# [x] _a_ `код` 1. раз')
    expect(parseInline('\\_a\\_ \\*b\\*').every((s) => s.kind === 'text')).toBe(true)
  })

  test('в пути от диска черта не экранирует и точку с подчёркиванием', () => {
    // Not CommonMark: `\.` and `\_` are escapes there, and a path would lose its separators.
    expect(plain(parseInline('C:\\Users\\x\\.claude\\_tmp\\a.ts'))).toBe('C:\\Users\\x\\.claude\\_tmp\\a.ts')
    expect(plain(parseInline('(\\\\server\\share\\.git)'))).toBe('(\\\\server\\share\\.git)')
    expect(plain(parseInline('src\\.config\\a.ts'))).toBe('src\\.config\\a.ts')
  })

  test('черта в конце строки остаётся', () => {
    expect(plain(parseInline('конец\\'))).toBe('конец\\')
  })
})

describe('ограда блока кода', () => {
  test('четыре обратных апострофа держат внутри три', () => {
    const blocks = parseMarkdown('````md\n```ts\nconst x = 1\n```\n````\nпосле')
    expect(blocks[0]).toEqual({ kind: 'code', language: 'md', code: '```ts\nconst x = 1\n```' })
    expect(blocks[1]).toMatchObject({ kind: 'paragraph' })
  })

  test('строка «```lang» внутри кода ограду не закрывает', () => {
    const blocks = parseMarkdown('```\nпример:\n```python\nprint(1)\n```\nхвост')
    expect(blocks[0]).toEqual({ kind: 'code', language: '', code: 'пример:\n```python\nprint(1)' })
    expect(plain(para(blocks[1]))).toBe('хвост')
  })

  test('тильды закрываются тильдами, а не апострофами', () => {
    expect(parseMarkdown('~~~sh\necho 1\n```\necho 2\n~~~')[0]).toEqual({
      kind: 'code',
      language: 'sh',
      code: 'echo 1\n```\necho 2'
    })
  })

  test('язык — первое слово после ограды', () => {
    expect(parseMarkdown('```ts title="a.ts"\nx\n```')[0]).toMatchObject({ language: 'ts', code: 'x' })
  })

  test('три апострофа с кодом в той же строке — не ограда', () => {
    expect(parseMarkdown('```код``` в строке')[0]).toMatchObject({ kind: 'paragraph' })
  })

  test('незакрытая ограда в потоке — код до конца', () => {
    expect(parseMarkdown('текст\n\n````\n```\nвнутри')[1]).toEqual({ kind: 'code', language: '', code: '```\nвнутри' })
  })

  test('отступ ограды снимается с её строк', () => {
    expect(parseMarkdown('  ```\n  a\n    b\n  ```')[0]).toMatchObject({ code: 'a\n  b' })
  })
})

describe('таблица', () => {
  test('сразу после строки абзаца, без пустой строки', () => {
    const blocks = parseMarkdown('Итог:\n| имя | цена |\n| --- | --- |\n| хлеб | 50 |')
    expect(blocks).toHaveLength(2)
    expect(plain(para(blocks[0]))).toBe('Итог:')
    expect(blocks[1]).toMatchObject({ kind: 'table' })
  })

  test('выравнивание колонок', () => {
    const table = parseMarkdown('| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 | 2 | 3 | 4 |')[0] as Of<'table'>
    expect(table.align).toEqual(['left', 'center', 'right', null])
  })

  test('экранированная черта остаётся в ячейке', () => {
    const table = parseMarkdown('| выражение | смысл |\n|---|---|\n| `a \\| b` | или \\| так |')[0] as Of<'table'>
    expect(table.rows[0]).toHaveLength(2)
    expect(table.rows[0]![0]).toEqual([{ kind: 'code', text: 'a | b' }])
    expect(plain(table.rows[0]![1]!)).toBe('или | так')
  })

  test('строка короче или длиннее шапки приводится к её ширине', () => {
    const table = parseMarkdown('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |')[0] as Of<'table'>
    expect(table.rows.map((r) => r.length)).toEqual([2, 2])
  })

  test('число колонок разделителя должно совпасть с шапкой', () => {
    expect(parseMarkdown('a | b\n---')[0]).toMatchObject({ kind: 'paragraph' })
    expect(parseMarkdown('a | b\n---|---|---')[0]).toMatchObject({ kind: 'paragraph' })
  })

  test('<br> в ячейке — перенос строки, а не текст', () => {
    const table = parseMarkdown('| a |\n|---|\n| раз<br>два<br/>три |')[0] as Of<'table'>
    expect(table.rows[0]![0]!.map((s) => s.kind)).toEqual(['text', 'break', 'text', 'break', 'text'])
  })
})

describe('выделение: правила примыкания', () => {
  // Covered: left/right flanking, the stricter rule for «_», the rule of three,
  // nesting through the delimiter stack. «~~» needs exactly two tildes.
  test.each([
    '2 * 3 * 4',
    'a_b_c',
    'snake_case_name',
    'путь_к_файлу и ещё_один',
    '* не курсив *',
    'a ** b ** c',
    '~~~ не то ~~~',
    'файлы *.ts и _private'
  ])('«%s» — просто текст', (source) => {
    const spans = parseInline(source)
    expect(spans.every((s) => s.kind === 'text')).toBe(true)
    expect(plain(spans)).toBe(source)
  })

  test('жирный вплотную к слову', () => {
    expect(parseInline('**bold**text')).toEqual([
      { kind: 'strong', spans: [{ kind: 'text', text: 'bold' }] },
      { kind: 'text', text: 'text' }
    ])
  })

  test('*a*, _a_ и ***оба***', () => {
    expect(parseInline('*a*')).toEqual([{ kind: 'em', spans: [{ kind: 'text', text: 'a' }] }])
    expect(parseInline('_a_')).toEqual([{ kind: 'em', spans: [{ kind: 'text', text: 'a' }] }])
    expect(parseInline('***оба***')).toEqual([
      { kind: 'em', spans: [{ kind: 'strong', spans: [{ kind: 'text', text: 'оба' }] }] }
    ])
    expect(parseInline('__жирный__')[0]).toMatchObject({ kind: 'strong' })
    expect(parseInline('~~нет~~')).toEqual([{ kind: 'strike', spans: [{ kind: 'text', text: 'нет' }] }])
  })

  test('вложенное выделение', () => {
    expect(parseInline('**жирный и *курсив* внутри**')).toEqual([
      {
        kind: 'strong',
        spans: [
          { kind: 'text', text: 'жирный и ' },
          { kind: 'em', spans: [{ kind: 'text', text: 'курсив' }] },
          { kind: 'text', text: ' внутри' }
        ]
      }
    ])
    expect(parseInline('*a **b** c*')).toEqual([
      {
        kind: 'em',
        spans: [
          { kind: 'text', text: 'a ' },
          { kind: 'strong', spans: [{ kind: 'text', text: 'b' }] },
          { kind: 'text', text: ' c' }
        ]
      }
    ])
  })

  test('жирный в кавычках и скобках, с кириллицей', () => {
    expect(parseInline('(**важно**)')[1]).toMatchObject({ kind: 'strong' })
    expect(parseInline('«_курсив_»')[1]).toMatchObject({ kind: 'em' })
    expect(parseInline('**Итог:** готово')[0]).toMatchObject({ kind: 'strong' })
  })

  test('код внутри выделения и звёздочки внутри кода', () => {
    expect(parseInline('**`a * b`** и `**`')).toEqual([
      { kind: 'strong', spans: [{ kind: 'code', text: 'a * b' }] },
      { kind: 'text', text: ' и ' },
      { kind: 'code', text: '**' }
    ])
  })
})

describe('код в строке', () => {
  test('снимается ровно по одному пробелу с краёв, и только если они с обеих сторон', () => {
    expect(parseInline('` a `')).toEqual([{ kind: 'code', text: 'a' }])
    expect(parseInline('`  a  `')).toEqual([{ kind: 'code', text: ' a ' }])
    expect(parseInline('` a`')).toEqual([{ kind: 'code', text: ' a' }])
    expect(parseInline('`a `')).toEqual([{ kind: 'code', text: 'a ' }])
    expect(parseInline('`  `')).toEqual([{ kind: 'code', text: '  ' }])
  })

  test('двойные апострофы держат одиночный внутри', () => {
    expect(parseInline('`` `a` ``')).toEqual([{ kind: 'code', text: '`a`' }])
    expect(parseInline('``a`b``')).toEqual([{ kind: 'code', text: 'a`b' }])
  })

  test('закрывает только ряд той же длины', () => {
    expect(parseInline('`a``b`')).toEqual([{ kind: 'code', text: 'a``b' }])
    expect(parseInline('``a` и всё')).toEqual([{ kind: 'text', text: '``a` и всё' }])
  })

  test('черта внутри кода не экранирует', () => {
    expect(parseInline('`C:\\*` и `\\n`')).toEqual([
      { kind: 'code', text: 'C:\\*' },
      { kind: 'text', text: ' и ' },
      { kind: 'code', text: '\\n' }
    ])
  })
})

describe('списки', () => {
  test('нумерованный список помнит, с какого числа начат', () => {
    expect(parseMarkdown('7. семь\n8. восемь')[0]).toMatchObject({ kind: 'list', ordered: true, start: 7 })
  })

  test('второй абзац пункта остаётся в пункте', () => {
    const list = parseMarkdown('1. первый\n\n   продолжение первого\n\n2. второй')[0] as Of<'list'>
    expect(list.items).toHaveLength(2)
    expect(plain(list.items[0]!.spans)).toBe('первый')
    expect(list.items[0]!.children).toHaveLength(1)
    expect(plain(para(list.items[0]!.children[0]))).toBe('продолжение первого')
  })

  test('блок кода под пунктом не рвёт список', () => {
    const blocks = parseMarkdown('1. поставить:\n   ```bash\n   npm i\n\n   npm test\n   ```\n2. запустить\n3. проверить')
    expect(blocks).toHaveLength(1)
    const list = blocks[0] as Of<'list'>
    expect(list.items).toHaveLength(3)
    expect(list.items[0]!.children).toEqual([{ kind: 'code', language: 'bash', code: 'npm i\n\nnpm test' }])
  })

  test('блок кода без отступа рвёт список, а номер следующего пункта сохраняется', () => {
    const blocks = parseMarkdown('1. поставить:\n```bash\nnpm i\n```\n2. запустить')
    expect(blocks.map((b) => b.kind)).toEqual(['list', 'code', 'list'])
    expect(blocks[2]).toMatchObject({ start: 2 })
  })

  test('вложенный список под нумерованным, с отступом в два пробела', () => {
    const list = parseMarkdown('1. верх\n  - низ\n  - ещё низ\n2. второй')[0] as Of<'list'>
    expect(list.items).toHaveLength(2)
    expect((list.items[0]!.children[0] as Of<'list'>).items).toHaveLength(2)
  })

  test('три уровня вложенности', () => {
    const list = parseMarkdown('- a\n  - b\n    - c\n  - d\n- e')[0] as Of<'list'>
    expect(list.items).toHaveLength(2)
    const second = list.items[0]!.children[0] as Of<'list'>
    expect(second.items).toHaveLength(2)
    expect((second.items[0]!.children[0] as Of<'list'>).items).toHaveLength(1)
  })

  test('строка-продолжение входит в текст пункта, с отступом и без', () => {
    const list = parseMarkdown('- первая строка\n  вторая строка\nтретья строка\n- другой')[0] as Of<'list'>
    expect(list.items).toHaveLength(2)
    expect(plain(list.items[0]!.spans)).toBe('первая строка\nвторая строка\nтретья строка')
  })

  test('пустая строка между пунктами список не рвёт, абзац после — рвёт', () => {
    const blocks = parseMarkdown('- раз\n\n- два\n\nабзац')
    expect(blocks.map((b) => b.kind)).toEqual(['list', 'paragraph'])
    expect((blocks[0] as Of<'list'>).items).toHaveLength(2)
  })

  test('маркированный и нумерованный подряд — два списка', () => {
    expect(parseMarkdown('- раз\n1. один').map((b) => b.kind)).toEqual(['list', 'list'])
  })

  test('число с точкой посреди абзаца список не начинает, единица — начинает', () => {
    expect(parseMarkdown('вышла в\n2019. Потом')).toHaveLength(1)
    expect(parseMarkdown('шаги:\n1. раз').map((b) => b.kind)).toEqual(['paragraph', 'list'])
  })

  test('чек-лист с вложенным списком', () => {
    const list = parseMarkdown('- [x] сделано\n  - деталь\n- [ ] нет')[0] as Of<'list'>
    expect(list.items[0]).toMatchObject({ checked: true })
    expect(list.items[0]!.children).toHaveLength(1)
    expect(list.items[1]).toMatchObject({ checked: false })
  })

  test('цитата и таблица внутри пункта', () => {
    const list = parseMarkdown('- пункт\n  > цитата\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |')[0] as Of<'list'>
    expect(list.items[0]!.children.map((b) => b.kind)).toEqual(['quote', 'table'])
  })

  test('черта из звёздочек — не пункт списка', () => {
    expect(parseMarkdown('- раз\n* * *\n- два').map((b) => b.kind)).toEqual(['list', 'rule', 'list'])
  })
})

describe('заголовки', () => {
  test('шесть уровней различимы, седьмой — текст', () => {
    const blocks = parseMarkdown('# 1\n## 2\n### 3\n#### 4\n##### 5\n###### 6\n####### 7')
    expect(blocks.map((b) => (b.kind === 'heading' ? b.level : b.kind))).toEqual([1, 2, 3, 4, 5, 6, 'paragraph'])
  })

  test('решётка без пробела — не заголовок', () => {
    expect(parseMarkdown('#тег и #fff')[0]).toMatchObject({ kind: 'paragraph' })
  })

  test('черта после абзаца — черта, а не заголовок', () => {
    // Setext headings are left out on purpose: a model's «---» means a rule.
    expect(parseMarkdown('абзац\n---\nещё').map((b) => b.kind)).toEqual(['paragraph', 'rule', 'paragraph'])
  })
})

describe('ссылки', () => {
  const href = (source: string): string[] => parseInline(source).flatMap((s) => (s.kind === 'link' ? [s.href] : []))

  test('знак в конце предложения в адрес не входит', () => {
    expect(href('см. https://example.com/a.')).toEqual(['https://example.com/a'])
    expect(href('https://example.com/a, потом')).toEqual(['https://example.com/a'])
    expect(href('(https://example.com/a)')).toEqual(['https://example.com/a'])
    expect(href('это https://example.com/a?b=1!')).toEqual(['https://example.com/a?b=1'])
    expect(href('«https://example.com/a».')).toEqual(['https://example.com/a'])
    expect(plain(parseInline('см. https://example.com/a.'))).toBe('см. https://example.com/a.')
  })

  test('парные скобки внутри адреса остаются', () => {
    expect(href('https://ru.wikipedia.org/wiki/Rust_(язык)')).toEqual(['https://ru.wikipedia.org/wiki/Rust_(язык)'])
    expect(href('(см. https://ru.wikipedia.org/wiki/Rust_(язык))')).toEqual(['https://ru.wikipedia.org/wiki/Rust_(язык)'])
    expect(href('[вики](https://ru.wikipedia.org/wiki/Rust_(язык))')).toEqual(['https://ru.wikipedia.org/wiki/Rust_(язык)'])
  })

  test('www. — ссылка на http', () => {
    const spans = parseInline('на www.example.com/docs.')
    expect(spans[1]).toEqual({
      kind: 'link',
      href: 'http://www.example.com/docs',
      spans: [{ kind: 'text', text: 'www.example.com/docs' }]
    })
    expect(href('awww.example.com и www. и www.a')).toEqual([])
  })

  test('адрес в угловых скобках', () => {
    expect(parseInline('<https://example.com/a>')).toEqual([
      { kind: 'link', href: 'https://example.com/a', spans: [{ kind: 'text', text: 'https://example.com/a' }] }
    ])
  })

  test('подчёркивания в адресе не делают курсив', () => {
    expect(href('https://example.com/a_b_c и _курсив_')).toEqual(['https://example.com/a_b_c'])
  })

  test('путь Windows как адрес ссылки цел', () => {
    expect(href('[файл](C:\\Users\\x\\a.ts)')).toEqual(['C:\\Users\\x\\a.ts'])
  })
})

describe('сырой HTML и чужие схемы', () => {
  test('теги остаются текстом', () => {
    for (const source of [
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '<a href="javascript:alert(1)">x</a>',
      '<iframe src="https://example.com"></iframe>'
    ]) {
      const blocks = parseMarkdown(source)
      expect(blocks).toHaveLength(1)
      const spans = para(blocks[0])
      // Nothing but text (and, for an address inside, a link to the browser).
      expect(spans.every((s) => s.kind === 'text' || (s.kind === 'link' && /^https:/.test(s.href)))).toBe(true)
      expect(plain(spans)).toBe(source)
    }
  })

  test('ссылка со схемой javascript:, data:, file:, vbscript: никуда не ведёт', () => {
    for (const address of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>1</b>', 'vbscript:x', 'file:///C:/a']) {
      const [span] = parseInline(`[жми](${address})`)
      expect(span).toMatchObject({ kind: 'link', href: address })
      expect(linkTarget(address)).toEqual({ kind: 'none' })
    }
  })

  test('сущности HTML читаются как знаки, а не как разметка', () => {
    expect(plain(parseInline('a &lt;b&gt; &amp; c&nbsp;d &#8212; &#x2014; &неизвестно; &copy'))).toBe(
      'a <b> & c\u00a0d — — &неизвестно; &copy'
    )
    expect(parseInline('&lt;script&gt;')).toEqual([{ kind: 'text', text: '<script>' }])
    expect(parseInline('`&lt;`')).toEqual([{ kind: 'code', text: '&lt;' }])
  })
})

describe('пока ответ печатается', () => {
  const streaming = { streaming: true }

  test('незакрытый жирный в самом конце не мигает звёздочками', () => {
    expect(para(parseMarkdown('итог: **важн', streaming)[0])).toEqual([
      { kind: 'text', text: 'итог: ' },
      { kind: 'strong', spans: [{ kind: 'text', text: 'важн' }] }
    ])
    expect(plain(para(parseMarkdown('итог: **', streaming)[0]))).toBe('итог: ')
  })

  test('незакрытый код в самом конце', () => {
    expect(para(parseMarkdown('команда `npm ru', streaming)[0]).at(-1)).toEqual({ kind: 'code', text: 'npm ru' })
    expect(plain(para(parseMarkdown('команда `', streaming)[0]))).toBe('команда ')
  })

  test('только в последнем блоке и только пока печатается', () => {
    const blocks = parseMarkdown('первый **абзац\n\nвторой', streaming)
    expect(para(blocks[0]).every((s) => s.kind === 'text')).toBe(true)
    expect(para(parseMarkdown('итог: **важн')[0])).toEqual([{ kind: 'text', text: 'итог: **важн' }])
  })

  test('одиночная звёздочка не делает курсивом хвост', () => {
    // «*.ts» and «2 *3» are too often not emphasis to guess while it streams.
    expect(para(parseMarkdown('файлы *.ts и', streaming)[0]).every((s) => s.kind === 'text')).toBe(true)
  })

  test('в последнем пункте списка тоже', () => {
    const list = parseMarkdown('- раз\n- **два', streaming)[0] as Of<'list'>
    expect(list.items[1]!.spans).toEqual([{ kind: 'strong', spans: [{ kind: 'text', text: 'два' }] }])
  })
})

describe('скорость разбора', () => {
  test('длинный ответ и вырожденные строки разбираются быстро', () => {
    const long = 'Обычный абзац с **жирным**, `кодом` и https://example.com/a_b ссылкой. '.repeat(4000)
    const nasty = [
      '* a '.repeat(5000),
      'a* '.repeat(5000),
      '*a '.repeat(5000),
      '` ``'.repeat(5000),
      '['.repeat(5000),
      '[a]('.repeat(3000),
      '\\'.repeat(10000),
      '_a'.repeat(5000),
      '- a\n'.repeat(5000),
      '> '.repeat(200) + 'a',
      '| a '.repeat(3000) + '|\n' + '|---'.repeat(3000) + '|'
    ]
    const started = Date.now()
    parseMarkdown(long)
    for (const source of nasty) parseMarkdown(source)
    expect(Date.now() - started).toBeLessThan(5000)
  })
})
