/**
 * What a player needs to know about H.265 Annex B before it can decode it.
 */

/** The NAL unit payload without its emulation prevention bytes (the 3 in 00 00 03). */
function unescape(data: Uint8Array, from: number, length: number): Uint8Array {
  const out: Array<number> = []
  let zeros = 0
  for (let i = from; i < data.length && out.length < length; i++) {
    const byte = data[i]!
    if (zeros >= 2 && byte === 3) {
      zeros = 0
      continue
    }
    zeros = byte === 0 ? zeros + 1 : 0
    out.push(byte)
  }
  return Uint8Array.from(out)
}

function reverseBits32(value: number): number {
  let reversed = 0
  for (let bit = 0; bit < 32; bit++) {
    reversed = (reversed << 1) | ((value >>> bit) & 1)
  }
  return reversed >>> 0
}

/**
 * The codec string WebCodecs wants, `hvc1.P.C.TL.B…` (ISO/IEC 14496-15, annex E), from the
 * profile, tier and level in an access unit's sequence parameter set. Undefined when the unit has
 * none.
 */
export function hevcCodecString(unit: Uint8Array): string | undefined {
  for (let i = 0; i + 5 < unit.length; i++) {
    if (unit[i] === 0 && unit[i + 1] === 0 && unit[i + 2] === 1 && ((unit[i + 3]! >> 1) & 0x3F) === 33) {
      // After the two header bytes: one byte of IDs, then profile_tier_level's general part.
      const sps = unescape(unit, i + 5, 13)
      if (sps.length < 13) {
        return undefined
      }
      const space = sps[1]! >> 6
      const tier = (sps[1]! >> 5) & 1
      const profile = sps[1]! & 0x1F
      const compatibility = ((sps[2]! << 24) | (sps[3]! << 16) | (sps[4]! << 8) | sps[5]!) >>> 0
      const constraints = [...sps.subarray(6, 12)]
      while (constraints.length > 0 && constraints.at(-1) === 0) {
        constraints.pop()
      }
      const hex = (value: number) => value.toString(16).toUpperCase()
      return [
        'hvc1',
        `${space ? 'ABC'[space - 1] : ''}${profile}`,
        hex(reverseBits32(compatibility)),
        `${tier ? 'H' : 'L'}${sps[12]}`,
        ...constraints.map(hex),
      ].join('.')
    }
  }
  return undefined
}
