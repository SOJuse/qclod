// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RibbonRow } from '../../src/renderer/components/RibbonItem'
import type { CardAnswers } from '../../src/renderer/chat/cardAnswers'
import type { RibbonItem } from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let made = 0
let live = 0
let fire: Array<() => void> = []

class FakeObserver {
  constructor(private readonly callback: () => void) {
    made++
  }
  observe(): void {
    live++
    fire.push(this.callback)
  }
  disconnect(): void {
    live--
    fire = fire.filter((f) => f !== this.callback)
  }
  unobserve(): void {}
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  made = 0
  live = 0
  fire = []
  vi.stubGlobal('ResizeObserver', FakeObserver)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function draw(item: RibbonItem, onMeasure: (id: string, height: number) => void): void {
  act(() =>
    root.render(
      createElement(RibbonRow, {
        item,
        byParent: new Map(),
        cwd: 'C:\\p',
        tabId: 't1',
        onMeasure,
        answers: {} as CardAnswers
      })
    )
  )
}

describe('строка ленты', () => {
  test('один ResizeObserver на жизнь строки, сколько бы раз она ни рисовалась', () => {
    const onMeasure = vi.fn()
    const notice = (text: string): RibbonItem => ({ kind: 'notice', id: 'r1', text, tone: 'info' })
    draw(notice('раз'), onMeasure)
    for (let i = 0; i < 20; i++) draw(notice(`раз ${i}`), onMeasure)
    expect(made).toBe(1)
    expect(live).toBe(1)
    // Measured at once, and again whenever the box changes.
    expect(onMeasure).toHaveBeenCalledTimes(1)
    expect(onMeasure).toHaveBeenLastCalledWith('r1', expect.any(Number))
    fire.forEach((f) => f())
    expect(onMeasure).toHaveBeenCalledTimes(2)
    act(() => root.render(null))
    expect(live).toBe(0)
  })

  test('весть наблюдателя о строке, которой уже нет в окне, — не её высота', () => {
    const onMeasure = vi.fn()
    draw({ kind: 'notice', id: 'r1', text: 'раз', tone: 'info' }, onMeasure)
    expect(onMeasure).toHaveBeenCalledTimes(1)
    // The browser reports the removed row's box (0×0) before the effect's cleanup has run.
    const late = [...fire]
    act(() => root.render(null))
    late.forEach((f) => f())
    expect(onMeasure).toHaveBeenCalledTimes(1)
  })

  test('другая строка на том же месте — свой наблюдатель и своя мерка', () => {
    const onMeasure = vi.fn()
    draw({ kind: 'notice', id: 'r1', text: 'раз', tone: 'info' }, onMeasure)
    draw({ kind: 'notice', id: 'r2', text: 'два', tone: 'info' }, onMeasure)
    expect(made).toBe(2)
    expect(live).toBe(1)
    expect(onMeasure).toHaveBeenLastCalledWith('r2', expect.any(Number))
  })

  test('незнакомый вид элемента — строка с его названием, а не пустота', () => {
    draw({ kind: 'изБудущего', id: 'r9' } as unknown as RibbonItem, vi.fn())
    const row = host.querySelector('[data-testid="row-unknown"]')
    expect(row?.textContent).toBe('Неизвестное событие: изБудущего')
  })

  test('конец хода с причиной и сжатие без чисел', () => {
    draw({ kind: 'turnEnd', id: 'r1', at: 0, failed: true, reason: 'достигнут предел шагов' }, vi.fn())
    expect(host.textContent).toContain('Остановлен: достигнут предел шагов · в ')
    draw({ kind: 'compaction', id: 'r2', trigger: 'auto', freedTokens: 0 }, vi.fn())
    expect(host.textContent).toBe('контекст сжат')
    draw({ kind: 'compaction', id: 'r3', trigger: 'manual', freedTokens: 1500 }, vi.fn())
    expect(host.textContent).toMatch(/^контекст сжат вручную · освободилось 1.500 токенов$/)
  })
})
