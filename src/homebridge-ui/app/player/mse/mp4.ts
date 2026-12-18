/**
 * What the Built-in player needs to know about the fragmented MP4 the server sends: the codec its
 * init segment declares, as a media element's source buffer wants it.
 */
import { hevcCodecFromProfile } from '../hevc.js'

/** Where a box of this type starts in `data`, from its size field; -1 when it is not there. */
function findBox(data: Uint8Array, type: string, from = 0): number {
  const code = [...type].map(char => char.charCodeAt(0))
  for (let i = from + 4; i + 4 <= data.length; i++) {
    if (data[i] === code[0] && data[i + 1] === code[1] && data[i + 2] === code[2] && data[i + 3] === code[3]) {
      return i - 4
    }
  }
  return -1
}

const hex = (byte: number) => byte.toString(16).padStart(2, '0').toUpperCase()

/**
 * The MIME type with its codec, `video/mp4; codecs="…"`, from the sample entry and its avcC or
 * hvcC box in the init segment at the start of `data`; undefined without one.
 */
export function mp4MimeType(data: Uint8Array): string | undefined {
  const moov = findBox(data, 'moov')
  if (moov < 0) {
    return undefined
  }
  for (const entry of ['avc1', 'avc3', 'hvc1', 'hev1']) {
    const at = findBox(data, entry, moov)
    if (at < 0) {
      continue
    }
    if (entry.startsWith('avc')) {
      // avcC: configurationVersion, then profile, its compatibility flags and the level.
      const config = findBox(data, 'avcC', at)
      if (config >= 0 && config + 12 <= data.length) {
        return `video/mp4; codecs="${entry}.${hex(data[config + 9]!)}${hex(data[config + 10]!)}${hex(data[config + 11]!)}"`
      }
    } else {
      // hvcC: configurationVersion, then the same 12 bytes as an SPS's profile, tier and level.
      const config = findBox(data, 'hvcC', at)
      if (config >= 0 && config + 21 <= data.length) {
        return `video/mp4; codecs="${hevcCodecFromProfile(entry, data.subarray(config + 9, config + 21))}"`
      }
    }
  }
  return undefined
}
