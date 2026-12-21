import { existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { LIBAV_FOLDER, LIBAV_NAME } from './vendor.js'

const folder = new URL('../../public/vendor/libav/', import.meta.url)

describe('the decoder files', () => {
  it('names the build that is in the vendor folder, with its checksums', () => {
    const sums = readFileSync(new URL('SHA256SUMS', folder), 'utf8')
    for (const file of [`${LIBAV_NAME}.mjs`, `${LIBAV_NAME}.wasm.mjs`, `${LIBAV_NAME}.wasm.wasm`]) {
      expect(sums).toMatch(new RegExp(`^[0-9a-f]{64} [ *]${file.replaceAll('.', '\\.')}$`, 'm'))
      expect(existsSync(new URL(file, folder))).toBe(true)
    }
  })

  it('finds the folder from the Worker\'s file in assets/', () => {
    // Vite puts the Worker in assets/; the public folder is copied beside it.
    expect(new URL(LIBAV_FOLDER, 'https://hb.test/plugin/assets/decoder.worker-abc.js').href)
      .toBe('https://hb.test/plugin/vendor/libav/')
  })
})
