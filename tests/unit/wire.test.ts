import { serialize } from 'node:v8'
import { describe, expect, test, vi } from 'vitest'
import { toWire, type WireStats } from '../../src/shared/wire'
import { installIpcWire, wireFor, LARGE_PAYLOAD_BYTES, type SendTarget } from '../../src/main/system/ipcWire'

describe('toWire', () => {
  test('plain data comes back equal', () => {
    const v = { a: 'x', n: 1.5, b: true, z: null, list: [1, 'два', { k: [] }], nested: { deep: { er: 'yes' } } }
    expect(toWire(v)).toEqual(v)
  })

  test('a Buffer from the pool goes as a Uint8Array copy of its own bytes only', () => {
    const pooled = Buffer.from('hello') // a view into node's shared 8 KiB pool
    expect(pooled.buffer.byteLength).toBeGreaterThan(pooled.length)
    const out = toWire({ data: pooled }) as { data: Uint8Array }
    expect(out.data).toBeInstanceOf(Uint8Array)
    expect(Buffer.isBuffer(out.data)).toBe(false)
    expect(out.data.buffer.byteLength).toBe(5)
    expect(Array.from(out.data)).toEqual(Array.from(Buffer.from('hello')))
  })

  test('functions, symbols and undefined are left out; in an array they are null', () => {
    const issues: string[] = []
    const out = toWire({ f: () => 1, s: Symbol('x'), u: undefined, arr: [() => 1, undefined, 2] }, {
      onIssue: (path, what) => issues.push(`${path} ${what}`)
    })
    expect(out).toEqual({ arr: [null, null, 2] })
    expect(issues).toContain('$.f function')
  })

  test('a cycle, a getter that throws and a class instance do not stop the copy', () => {
    const a: Record<string, unknown> = { name: 'a' }
    a['self'] = a
    Object.defineProperty(a, 'bad', { enumerable: true, get: () => { throw new Error('boom') } })
    class Thing {
      x = 1
      method(): void {}
    }
    const out = toWire({ a, thing: new Thing() }) as unknown as Record<string, Record<string, unknown>>
    expect(out['a']).toEqual({ name: 'a', self: null })
    expect(out['thing']).toEqual({ x: 1 })
    expect(Object.getPrototypeOf(out['thing'])).toBe(Object.prototype)
  })

  test('an Error goes as name, message and stack', () => {
    const out = toWire({ err: new TypeError('плохо') }) as unknown as { err: Record<string, unknown> }
    expect(out.err).toMatchObject({ name: 'TypeError', message: 'плохо' })
    expect(typeof out.err['stack']).toBe('string')
  })

  test('nesting past maxDepth becomes null instead of overflowing the serializer', () => {
    let deep: Record<string, unknown> = { leaf: true }
    for (let i = 0; i < 10_000; i++) deep = { next: deep }
    const out = toWire(deep, { maxDepth: 128 })
    // The copy is bounded and clones without trouble.
    expect(() => serialize(out)).not.toThrow()
    let depth = 0
    let at: unknown = out
    while (at && typeof at === 'object') {
      at = (at as Record<string, unknown>)['next']
      depth++
    }
    expect(depth).toBeLessThanOrEqual(129)
  })

  test('a detached ArrayBuffer is an empty Uint8Array, not a clone error', () => {
    const buf = new ArrayBuffer(8)
    structuredClone(buf, { transfer: [buf] }) // detaches it
    const out = toWire({ buf }) as unknown as { buf: Uint8Array }
    expect(out.buf.byteLength).toBe(0)
    expect(() => serialize(out)).not.toThrow()
  })

  test('Date, Map and Set stay what they are, with plain contents', () => {
    const when = new Date(1_000)
    const out = toWire({ when, m: new Map([['k', { f: () => 1, v: 1 }]]), s: new Set([1]) }) as Record<string, unknown>
    expect(out['when']).toEqual(when)
    expect(out['m']).toEqual(new Map([['k', { v: 1 }]]))
    expect(out['s']).toEqual(new Set([1]))
  })

  test('stats count the bytes', () => {
    const stats: WireStats = { bytes: 0 }
    toWire({ text: 'x'.repeat(1000), bin: new Uint8Array(500) }, {}, stats)
    expect(stats.bytes).toBeGreaterThanOrEqual(1500)
  })
})

describe('installIpcWire', () => {
  test('handle answers and send payloads are made plain; the log says which channel, once', async () => {
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    const ipcMain = { handle: (ch: string, fn: (...a: unknown[]) => unknown) => void handlers.set(ch, fn) }
    let created: ((e: unknown, c: SendTarget) => void) | null = null
    const app = { on: (_ev: string, cb: (e: unknown, c: SendTarget) => void) => void (created = cb) }
    const extra = vi.fn()
    const log = vi.fn()
    const wire = installIpcWire({
      ipcMain,
      app,
      crashReporter: { start: () => undefined, addExtraParameter: extra },
      log
    })

    ipcMain.handle('files:preview', async () => ({ bytes: Buffer.from('ab'), fn: () => 1 }))
    const answer = (await handlers.get('files:preview')!({})) as Record<string, unknown>
    expect(Buffer.isBuffer(answer['bytes'])).toBe(false)
    expect(answer).not.toHaveProperty('fn')
    expect(wire.last()).toBe('handle:files:preview')
    expect(extra).toHaveBeenLastCalledWith('lastIpc', 'handle:files:preview')

    const sent: unknown[][] = []
    const contents: SendTarget = { send: (...a: unknown[]) => void sent.push(a) }
    created!({}, contents)
    contents.send('terminal:data', { data: Buffer.from('x'), err: new Error('e') })
    contents.send('terminal:data', { data: Buffer.from('y'), err: new Error('e') })
    expect(sent).toHaveLength(2)
    expect(Buffer.isBuffer((sent[0]![1] as Record<string, unknown>)['data'])).toBe(false)
    expect(wire.last()).toBe('send:terminal:data')
    // One line per channel, not one per message.
    expect(log.mock.calls.filter((c) => String(c[0].message).includes('terminal:data'))).toHaveLength(1)
  })

  test('обработчик вызывается микрозадачей, а не в стеке, из которого его зовёт Electron', async () => {
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    const ipcMain = { handle: (ch: string, fn: (...a: unknown[]) => unknown) => void handlers.set(ch, fn) }
    installIpcWire({ ipcMain, app: { on: () => undefined }, log: vi.fn() })
    const order: string[] = []
    ipcMain.handle('agent:send', (_e: unknown, text: unknown) => {
      order.push(`обработчик: ${String(text)}`)
      return true
    })
    const answer = handlers.get('agent:send')!({}, 'привет')
    order.push('стек вызова кончился')
    expect(await answer).toBe(true)
    expect(order).toEqual(['стек вызова кончился', 'обработчик: привет'])
  })

  test('a huge payload is noted with its size', () => {
    const log = vi.fn()
    wireFor('ribbon:changed', { text: 'x'.repeat(LARGE_PAYLOAD_BYTES + 10) }, log, new Set())
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('большое сообщение') }))
  })
})
