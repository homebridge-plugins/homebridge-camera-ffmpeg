import type { IncomingMessage } from 'node:http'

import { Buffer } from 'node:buffer'

// A camera picture, even a large one, stays far below this.
export const MAX_POSTED_IMAGE_BYTES = 10 * 1024 * 1024

/** Whether the data starts like a JPEG file. HomeKit takes snapshots as JPEG only. */
export function isJpeg(data: Buffer): boolean {
  return data.length > 3 && data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF
}

/** Whether a request's Content-Type can carry an image: the image itself, or a form with one. */
export function mayCarryImage(contentType?: string): boolean {
  return /^\s*(?:image\/|multipart\/form-data)/i.test(contentType ?? '')
}

/**
 * Reads a request body of at most `limit` bytes. Rejects a larger one without reading the rest.
 */
export function readBody(request: IncomingMessage, limit = MAX_POSTED_IMAGE_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length'])
    if (declared > limit) {
      reject(new Error('The image is too large.'))
      return
    }
    const chunks: Array<Buffer> = []
    let length = 0
    request.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > limit) {
        request.destroy()
        reject(new Error('The image is too large.'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

/**
 * Finds the JPEG image in a request body: the body itself, or in a multipart form the first part
 * that is a JPEG image. Forms that tools such as SynoAI send often give the part no Content-Type,
 * so the content decides.
 */
export function postedJpeg(body: Buffer, contentType?: string): Buffer | undefined {
  const boundary = /^\s*multipart\/form-data\s*;.*\bboundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType ?? '')
  if (!boundary) {
    return isJpeg(body) ? body : undefined
  }
  const delimiter = Buffer.from(`--${boundary[1] ?? boundary[2]}`)
  let start = body.indexOf(delimiter)
  while (start >= 0) {
    const next = body.indexOf(delimiter, start + delimiter.length)
    if (next < 0) {
      break
    }
    const part = body.subarray(start + delimiter.length, next)
    const headerEnd = part.indexOf('\r\n\r\n')
    if (headerEnd >= 0) {
      let content = part.subarray(headerEnd + 4)
      // The line break before the next delimiter belongs to the delimiter.
      if (content.subarray(-2).toString() === '\r\n') {
        content = content.subarray(0, -2)
      }
      if (isJpeg(content)) {
        return content
      }
    }
    start = next
  }
  return undefined
}
