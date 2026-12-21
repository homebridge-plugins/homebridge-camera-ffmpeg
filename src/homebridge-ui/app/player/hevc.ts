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
      return sps.length < 13 ? undefined : hevcCodecFromProfile('hvc1', sps.subarray(1))
    }
  }
  return undefined
}

/**
 * The codec string from the 12 bytes of profile, tier and level that an SPS and an hvcC box both
 * carry: profile space, tier and profile; 32 compatibility flags; 6 bytes of constraint flags; the
 * level.
 */
export function hevcCodecFromProfile(sampleEntry: string, bytes: Uint8Array): string {
  const space = bytes[0]! >> 6
  const tier = (bytes[0]! >> 5) & 1
  const profile = bytes[0]! & 0x1F
  const compatibility = ((bytes[1]! << 24) | (bytes[2]! << 16) | (bytes[3]! << 8) | bytes[4]!) >>> 0
  const constraints = [...bytes.subarray(5, 11)]
  while (constraints.length > 0 && constraints.at(-1) === 0) {
    constraints.pop()
  }
  const hex = (value: number) => value.toString(16).toUpperCase()
  return [
    sampleEntry,
    `${space ? 'ABC'[space - 1] : ''}${profile}`,
    hex(reverseBits32(compatibility)),
    `${tier ? 'H' : 'L'}${bytes[11]}`,
    ...constraints.map(hex),
  ].join('.')
}
