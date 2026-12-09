/**
 * Hotfix 1.0.5: what crosses from main to the window is plain data.
 *
 * Electron clones every IPC payload with V8's serializer in the main process.
 * On a Mac Qclod 1.0.4 died there — `node::OnFatalError` under
 * `v8::ValueSerializer::WriteValue`, deep in a recursive walk of some object —
 * which takes the whole app down with no JS stack to read. `toWire` makes the
 * copy the serializer then walks: strings, numbers, booleans, null, arrays,
 * plain objects; bytes as a fresh Uint8Array of their own (never a view into
 * node's pool or a detached buffer); an Error as `{ name, message, stack }`;
 * Date, Map and Set as themselves with plain contents. Functions, symbols and
 * other host objects are left out; a cycle and anything nested past
 * `maxDepth` become null. Never throws: a getter that throws costs its key.
 */

export interface WireOptions {
  /** Deeper than this becomes null (default 128). */
  maxDepth?: number
  /** Told about each thing that was not plain data (a path and what it was). */
  onIssue?: (path: string, what: string) => void
}

export interface WireStats {
  /** Roughly how many bytes of text and binary the copy holds. */
  bytes: number
}

const DEFAULT_DEPTH = 128

export function toWire<T>(value: T, opts: WireOptions = {}, stats?: WireStats): T {
  const maxDepth = opts.maxDepth ?? DEFAULT_DEPTH
  const issue = opts.onIssue ?? (() => undefined)
  const ancestors = new Set<object>()
  const count = (n: number): void => {
    if (stats) stats.bytes += n
  }

  const walk = (v: unknown, depth: number, path: string): unknown => {
    switch (typeof v) {
      case 'string':
        count(v.length)
        return v
      case 'number':
      case 'boolean':
        count(8)
        return v
      case 'undefined':
        return undefined
      case 'bigint':
        issue(path, 'bigint')
        return v.toString()
      case 'function':
      case 'symbol':
        issue(path, typeof v)
        return undefined
    }
    if (v === null) return null
    const obj = v as object
    if (depth >= maxDepth) {
      issue(path, 'too deep')
      return null
    }
    if (ancestors.has(obj)) {
      issue(path, 'cycle')
      return null
    }
    if (ArrayBuffer.isView(obj)) return bytesOf(obj, path)
    if (obj instanceof ArrayBuffer) return bytesOf(obj, path)
    if (obj instanceof Date) {
      const t = obj.getTime()
      return new Date(Number.isFinite(t) ? t : 0)
    }
    if (obj instanceof Error) {
      issue(path, 'Error')
      return {
        name: String(safeGet(obj, 'name') ?? 'Error'),
        message: String(safeGet(obj, 'message') ?? ''),
        ...(typeof safeGet(obj, 'stack') === 'string' ? { stack: safeGet(obj, 'stack') as string } : {})
      }
    }
    if (obj instanceof RegExp) return obj.toString()
    ancestors.add(obj)
    try {
      if (Array.isArray(obj)) {
        const out: unknown[] = new Array(obj.length)
        for (let i = 0; i < obj.length; i++) {
          const item = walk(safeIndex(obj, i), depth + 1, `${path}[${i}]`)
          out[i] = item === undefined ? null : item
        }
        return out
      }
      if (obj instanceof Map) {
        const out = new Map<unknown, unknown>()
        for (const [k, val] of obj) out.set(walk(k, depth + 1, `${path}<key>`), walk(val, depth + 1, `${path}<value>`))
        return out
      }
      if (obj instanceof Set) {
        const out = new Set<unknown>()
        for (const val of obj) out.add(walk(val, depth + 1, `${path}<item>`))
        return out
      }
      const proto = Object.getPrototypeOf(obj) as unknown
      if (proto !== Object.prototype && proto !== null) {
        const name = (proto as { constructor?: { name?: string } }).constructor?.name ?? 'object'
        issue(path, `class ${name}`)
      }
      const out: Record<string, unknown> = {}
      let keys: string[]
      try {
        keys = Object.keys(obj)
      } catch {
        issue(path, 'keys threw')
        return {}
      }
      for (const key of keys) {
        let item: unknown
        try {
          item = (obj as Record<string, unknown>)[key]
        } catch {
          issue(`${path}.${key}`, 'getter threw')
          continue
        }
        const copied = walk(item, depth + 1, `${path}.${key}`)
        if (copied !== undefined) {
          count(key.length)
          out[key] = copied
        }
      }
      return out
    } finally {
      ancestors.delete(obj)
    }
  }

  const bytesOf = (b: ArrayBufferView | ArrayBuffer, path: string): Uint8Array => {
    try {
      const view =
        b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
      // A copy of its own: never a window into node's shared pool.
      const copy = new Uint8Array(view.byteLength)
      copy.set(view)
      count(copy.byteLength)
      return copy
    } catch {
      issue(path, 'unreadable bytes')
      return new Uint8Array(0)
    }
  }

  return walk(value, 0, '$') as T
}

function safeGet(obj: object, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function safeIndex(arr: unknown[], i: number): unknown {
  try {
    return arr[i]
  } catch {
    return undefined
  }
}
