/**
 * Sound as numbers: G.711 and 16-bit PCM to samples, channels to one, and how loud it is. No
 * browser API, so the Worker, the page and the tests share it.
 */

function mulawSample(byte: number): number {
  const u = ~byte & 0xFF
  const exponent = (u >> 4) & 0x07
  const magnitude = (((u & 0x0F) << 3) + 0x84) << exponent
  return (u & 0x80 ? 0x84 - magnitude : magnitude - 0x84)
}

function alawSample(byte: number): number {
  const a = byte ^ 0x55
  const exponent = (a >> 4) & 0x07
  let magnitude = (a & 0x0F) << 4
  magnitude = exponent === 0 ? magnitude + 8 : (magnitude + 0x108) << (exponent - 1)
  return a & 0x80 ? magnitude : -magnitude
}

/** G.711's 256 values as 16-bit samples (ITU-T G.711), worked out once. */
const TABLES = {
  mu: Int16Array.from({ length: 256 }, (_, byte) => mulawSample(byte)),
  a: Int16Array.from({ length: 256 }, (_, byte) => alawSample(byte)),
}

/** G.711 bytes to samples between -1 and 1. */
export function decodeG711(bytes: Uint8Array, law: 'mu' | 'a'): Float32Array {
  const table = TABLES[law]
  const samples = new Float32Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) {
    samples[i] = table[bytes[i]!]! / 32768
  }
  return samples
}

/** Signed 16-bit little-endian PCM to samples between -1 and 1. */
export function decodeS16le(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const samples = new Float32Array(bytes.byteLength >> 1)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 32768
  }
  return samples
}

/** Interleaved channels to one, by their average. */
export function toMono(samples: Float32Array, channels: number): Float32Array {
  if (channels <= 1) {
    return samples
  }
  const mono = new Float32Array(Math.floor(samples.length / channels))
  for (let i = 0; i < mono.length; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) {
      sum += samples[i * channels + c]!
    }
    mono[i] = sum / channels
  }
  return mono
}

/** The quietest level the meter shows, in dB below full scale. */
export const SILENCE_DB = -60

/** The loudest sample, in dB below full scale; {@link SILENCE_DB} at most. */
export function peakDb(samples: Float32Array): number {
  let peak = 0
  for (const sample of samples) {
    peak = Math.max(peak, Math.abs(sample))
  }
  return peak > 0 ? Math.max(SILENCE_DB, Math.min(0, 20 * Math.log10(peak))) : SILENCE_DB
}
