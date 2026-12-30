import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { JPEG_TRAILING_BYTES, jpegFault, jpegSize } from './jpeg.js'
import { JPEG } from './snapshotServer.test.helper.js'

describe('a JPEG\'s markers', () => {
  it('give its size from the frame header, past fill bytes and markers without a length', () => {
    expect(jpegSize(JPEG)).toEqual({ width: 64, height: 48 })
    const filled = Buffer.concat([JPEG.subarray(0, 2), Buffer.from([0xFF, 0xFF, 0xFF, 0xD0]), JPEG.subarray(2)])
    expect(jpegSize(filled)).toEqual({ width: 64, height: 48 })
    expect(jpegSize(Buffer.from('not a picture'))).toBeUndefined()
    expect(jpegSize(JPEG.subarray(0, 8))).toBeUndefined()
  })

  it('take a whole picture, also with a few bytes after its end, as some cameras pad it', () => {
    expect(jpegFault(JPEG)).toBeUndefined()
    expect(jpegFault(Buffer.concat([JPEG, Buffer.alloc(JPEG_TRAILING_BYTES)]))).toBeUndefined()
    expect(jpegFault(Buffer.concat([JPEG, Buffer.from('\r\n')]))).toBeUndefined()
  })

  it('refuse what only starts like one, one cut off, and one with more after its end', () => {
    expect(jpegFault(Buffer.from('<html></html>'))).toBe('start')
    expect(jpegFault(Buffer.from([0xFF, 0xD8]))).toBe('frame')
    expect(jpegFault(Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]))).toBe('frame')
    // An HTML page after the two bytes of the signature.
    expect(jpegFault(Buffer.concat([Buffer.from([0xFF, 0xD8]), Buffer.from('<html><body>Sign in</body></html>')]))).toBe('frame')
    // The frame header and no scan.
    expect(jpegFault(JPEG.subarray(0, 21))).toBe('scan')
    // A scan with no frame header before it.
    expect(jpegFault(Buffer.concat([JPEG.subarray(0, 2), JPEG.subarray(21)]))).toBe('frame')
    // Cut off in the scan.
    expect(jpegFault(JPEG.subarray(0, JPEG.length - 2))).toBe('end')
    expect(jpegFault(Buffer.concat([JPEG, Buffer.alloc(JPEG_TRAILING_BYTES + 1)]))).toBe('end')
    // An end marker before the scan is not the picture's end.
    expect(jpegFault(Buffer.concat([JPEG.subarray(0, 21), Buffer.from([0xFF, 0xD9])]))).toBe('scan')
  })
})
