import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const TOKENS = resolve(__dirname, '../../../src/renderer/styles/tokens.css')

let cache: Map<string, string> | null = null

function tokens(): Map<string, string> {
  if (cache) return cache
  cache = new Map()
  for (const m of readFileSync(TOKENS, 'utf8').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    // The first declaration is the :root one; later ones are per-platform overrides.
    if (!cache.has(m[1]!)) cache.set(m[1]!, m[2]!.trim())
  }
  return cache
}

/** A token's value as tokens.css declares it, with `var(--x)` followed to the end: `#9d8cff`, `6px`. */
export function tokenValue(name: string): string {
  let value = tokens().get(name)
  for (let hops = 0; value !== undefined && hops < 8; hops++) {
    const ref = value.match(/^var\((--[\w-]+)\)$/)
    if (!ref) return value
    value = tokens().get(ref[1]!)
  }
  throw new Error(`tokens.css: ${name} is not declared`)
}

/** A colour token the way computed styles write it: `rgb(157, 140, 255)`. */
export function tokenRgb(name: string): string {
  const hex = tokenValue(name).match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!hex) throw new Error(`tokens.css: ${name} is not a #rrggbb colour (${tokenValue(name)})`)
  return `rgb(${hex.slice(1).map((h) => parseInt(h, 16)).join(', ')})`
}
