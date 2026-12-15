import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { Markdown } from '@renderer/markdown/Markdown'

function html(text: string, streaming = false): string {
  return renderToStaticMarkup(createElement(Markdown, { text, streaming }))
}

describe('Markdown: что попадает в DOM', () => {
  test('сырой HTML остаётся текстом, чужая схема не становится адресом', () => {
    const out = html(
      [
        '<script>alert(1)</script>',
        '<img src=x onerror="alert(1)">',
        '[жми](javascript:alert(1)) и [данные](data:text/html,x)',
        '![картинка](javascript:alert(2))',
        '<a href="javascript:alert(3)">x</a>'
      ].join('\n\n')
    )
    expect(out).not.toMatch(/<script|<img|<iframe|<a |onerror="/i)
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out).not.toMatch(/href="(?!https?:)/i)
    expect(out).not.toMatch(/ src="/i)
    // The words of a link that leads nowhere are still there to read.
    expect(out).toContain('жми')
  })

  test('http-ссылка — настоящий адрес', () => {
    expect(html('[сайт](https://example.com/a)')).toContain('href="https://example.com/a"')
  })

  test('уровни заголовков: на один ниже, шестой — по роли', () => {
    const out = html('# 1\n## 2\n##### 5\n###### 6')
    expect(out).toContain('<h2 class="md-h md-h1"><span>1</span></h2>')
    expect(out).toContain('<h3 class="md-h md-h2"><span>2</span></h3>')
    expect(out).toContain('<h6 class="md-h md-h5"><span>5</span></h6>')
    expect(out).toContain('<div role="heading" aria-level="7" class="md-h md-h6"><span>6</span></div>')
  })

  test('выравнивание колонок и номер начала списка', () => {
    const out = html('| a | b |\n|:-:|--:|\n| 1 | 2 |\n\n5. пять\n6. шесть')
    expect(out).toContain('<th class="is-center">')
    expect(out).toContain('<td class="is-right">')
    expect(out).toContain('<ol class="md-list" start="5">')
  })

  test('код и второй абзац — внутри пункта списка', () => {
    const out = html('1. раз\n\n   ещё абзац\n   ```sh\n   ls\n   ```\n2. два')
    expect(out.match(/<ol/g)).toHaveLength(1)
    expect(out).toMatch(/<li>.*раз.*<p class="md-p">.*ещё абзац.*md-codeblock.*<\/li><li>.*два/s)
  })

  test('пункт чек-листа держит вложенное под своим текстом', () => {
    const out = html('- [x] сделано\n  - деталь')
    expect(out).toMatch(/<li class="md-task"><span class="md-check is-done"[^>]*>.*<\/span><div class="md-task-body">.*сделано.*<ul class="md-list">/s)
  })

  test('пока печатается, незакрытый жирный в конце — уже жирный', () => {
    expect(html('итог: **важн', true)).toContain('<strong>')
    expect(html('итог: **важн')).not.toContain('<strong>')
  })
})
