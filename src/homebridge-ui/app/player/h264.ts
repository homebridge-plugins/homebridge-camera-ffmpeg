/**
 * What a player needs to know about H.264 Annex B before it can decode it.
 */

/** The NAL unit types in an access unit, in order. */
export function nalTypes(unit: Uint8Array): Array<number> {
  const types: Array<number> = []
  for (let i = 0; i + 3 < unit.length; i++) {
    if (unit[i] === 0 && unit[i + 1] === 0 && unit[i + 2] === 1) {
      types.push(unit[i + 3]! & 0x1F)
      i += 3
    }
  }
  return types
}

/**
 * The codec string WebCodecs wants, `avc1.PPCCLL`, from the sequence parameter set in an access
 * unit: its profile, constraint flags and level. Undefined when the unit has none.
 */
export function avcCodecString(unit: Uint8Array): string | undefined {
  for (let i = 0; i + 6 < unit.length; i++) {
    if (unit[i] === 0 && unit[i + 1] === 0 && unit[i + 2] === 1 && (unit[i + 3]! & 0x1F) === 7) {
      const hex = (byte: number) => byte.toString(16).padStart(2, '0')
      return `avc1.${hex(unit[i + 4]!)}${hex(unit[i + 5]!)}${hex(unit[i + 6]!)}`
    }
  }
  return undefined
}

/** Joins the base64 pieces of one access unit. */
export function joinBase64(pieces: Array<string>): Uint8Array {
  const parts = pieces.map((piece) => {
    const binary = atob(piece)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  })
  if (parts.length === 1) {
    return parts[0]!
  }
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}
