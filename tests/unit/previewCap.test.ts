import { describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readCapped } from '../../src/main/files/viewerIpc'

describe('readCapped', () => {
  test('reads a small file whole and refuses one over the cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qclod-cap-'))
    try {
      const small = join(dir, 's.bin')
      const big = join(dir, 'b.bin')
      writeFileSync(small, Buffer.alloc(10, 1))
      writeFileSync(big, Buffer.alloc(21, 1))
      expect((await readCapped(small, 20))?.length).toBe(10)
      expect(await readCapped(big, 20)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
