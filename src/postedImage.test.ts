import { Buffer } from 'node:buffer'
import { PassThrough } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { isJpeg, mayCarryImage, postedJpeg, readBody } from './postedImage.js'

const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xDB, 9, 8, 7, 0xFF, 0xD9])

function form(boundary: string, parts: Array<{ headers: string, content: Buffer | string }>): Buffer {
  return Buffer.concat([
    ...parts.flatMap(part => [Buffer.from(`--${boundary}\r\n${part.headers}\r\n\r\n`), Buffer.from(part.content), Buffer.from('\r\n')]),
    Buffer.from(`--${boundary}--\r\n`),
  ])
}

describe('posted images', () => {
  it('takes a JPEG sent as the body', () => {
    expect(postedJpeg(jpeg, 'image/jpeg')).toEqual(jpeg)
  })

  it('finds the JPEG in a form, with or without a Content-Type for it', () => {
    const body = form('XyZ', [
      { headers: 'Content-Disposition: form-data; name="text"', content: 'Car detected' },
      { headers: 'Content-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg', content: jpeg },
    ])
    expect(postedJpeg(body, 'multipart/form-data; boundary=XyZ')).toEqual(jpeg)

    const synoai = form('fd0e', [{ headers: 'Content-Disposition: form-data; name=image; filename=Front.jpeg', content: jpeg }])
    expect(postedJpeg(synoai, 'multipart/form-data; boundary="fd0e"')).toEqual(jpeg)
  })

  it('refuses what is not a JPEG', () => {
    const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    expect(postedJpeg(png, 'image/png')).toBeUndefined()
    expect(postedJpeg(form('b', [{ headers: 'Content-Disposition: form-data; name="image"', content: png }]), 'multipart/form-data; boundary=b')).toBeUndefined()
    expect(postedJpeg(Buffer.alloc(0), 'image/jpeg')).toBeUndefined()
    expect(isJpeg(Buffer.from([0xFF, 0xD8]))).toBe(false)
  })

  it('knows which requests can carry an image', () => {
    expect(mayCarryImage('image/jpeg')).toBe(true)
    expect(mayCarryImage('Multipart/Form-Data; boundary=x')).toBe(true)
    expect(mayCarryImage('application/json')).toBe(false)
    expect(mayCarryImage(undefined)).toBe(false)
  })

  it('stops reading a body over the limit', async () => {
    const request = Object.assign(new PassThrough(), { headers: {} }) as any
    const reading = readBody(request, 1000)
    request.write(Buffer.alloc(600))
    request.write(Buffer.alloc(600))
    await expect(reading).rejects.toThrow('too large')

    const declared = Object.assign(new PassThrough(), { headers: { 'content-length': '5000' } }) as any
    await expect(readBody(declared, 1000)).rejects.toThrow('too large')
  })
})
