/**
 * Reading a JPEG's markers without decoding it: its size, and whether it is a whole picture, as a
 * snapshot from a camera must be before it is sent to HomeKit as it came.
 *
 * Runs in the plugin and in the settings page's server. No Node or Homebridge imports here.
 */

/** Bytes after the picture's end marker that still count as a whole picture: some cameras pad it. */
export const JPEG_TRAILING_BYTES = 64

/** A frame header (SOF): baseline, progressive, lossless and arithmetic, not DHT (C4), JPG (C8) or DAC (CC). */
function isFrameHeader(marker: number): boolean {
  return marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC
}

/** What the segments before the first scan hold, as far as they could be read. */
interface Header {
  /** The frame header's width and height. */
  size?: { width: number, height: number }
  /** Where the first scan's header (SOS) starts; undefined when there is none before the end. */
  scan?: number
}

/**
 * Walks a JPEG's segments from its start (SOI) to its first scan (SOS), as far as the data and
 * their lengths hold. Undefined for data that does not start as a JPEG.
 */
function readHeader(data: Uint8Array): Header | undefined {
  if (data.length < 2 || data[0] !== 0xFF || data[1] !== 0xD8) {
    return undefined
  }
  const header: Header = {}
  let i = 2
  while (i + 1 < data.length) {
    if (data[i] !== 0xFF) {
      return header
    }
    const marker = data[i + 1]!
    if (marker === 0xFF) {
      // Fill byte.
      i += 1
      continue
    }
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
      // Markers without a length.
      i += 2
      continue
    }
    if (marker === 0xDA) {
      header.scan = i
      return header
    }
    if (marker === 0xD9 || i + 3 >= data.length) {
      return header
    }
    const length = (data[i + 2]! << 8) | data[i + 3]!
    if (length < 2) {
      return header
    }
    if (isFrameHeader(marker) && header.size === undefined && i + 8 < data.length) {
      header.size = { height: (data[i + 5]! << 8) | data[i + 6]!, width: (data[i + 7]! << 8) | data[i + 8]! }
    }
    i += 2 + length
  }
  return header
}

/** Width and height from a JPEG's frame header, without decoding it. */
export function jpegSize(data: Uint8Array): { width: number, height: number } | undefined {
  return readHeader(data)?.size
}

/** Why data is not a whole JPEG, or undefined when it is one. */
export type JpegFault = 'start' | 'frame' | 'scan' | 'end'

/**
 * Whether data is a whole JPEG, as far as its markers say: it starts with SOI, has a frame header
 * (SOF) before its first scan (SOS), and ends with EOI after that scan, with at most
 * JPEG_TRAILING_BYTES after it. Undefined when it is; otherwise what is wrong. A picture cut off
 * by the network, or anything else that starts with the same two bytes, is not one.
 */
export function jpegFault(data: Uint8Array): JpegFault | undefined {
  const header = readHeader(data)
  if (!header) {
    return 'start'
  }
  if (header.scan === undefined) {
    return header.size ? 'scan' : 'frame'
  }
  if (!header.size) {
    return 'frame'
  }
  // A scan's data never holds FF D9: an FF in it is followed by 00 or a restart marker.
  for (let i = data.length - 2; i > header.scan && i >= data.length - 2 - JPEG_TRAILING_BYTES; i--) {
    if (data[i] === 0xFF && data[i + 1] === 0xD9) {
      return undefined
    }
  }
  return 'end'
}
