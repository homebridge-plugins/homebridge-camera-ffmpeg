/**
 * HomeKit Secure Video recordings of the camera's own H.264, without converting it
 * (`recordingCopy`): whether HomeKit can take what the camera sends.
 *
 * FFmpeg says what that is in the recording's initialization segment, before anything of the
 * recording is sent, so a camera whose video does not fit is recorded converted instead, from the
 * same request. How far its keyframes are apart shows only while it records, as each fragment
 * starts with one.
 */
import type { Buffer } from 'node:buffer'

import { boxes, only } from './recordingSilence.js'

/**
 * The longest time between keyframes, in seconds. HomeKit asks for fragments of 4 seconds, and a
 * fragment of the camera's own video lasts from one keyframe to the next.
 */
export const MAX_KEYFRAME_INTERVAL = 5

/** The video track of a fragmented MP4, from its initialization segment. */
export interface Mp4VideoTrack {
  trackId: number
  /** Units of the track's times in a second. */
  timescale: number
  /** The sample entry's type: `avc1` for H.264. */
  format: string
  width: number
  height: number
  /** H.264's profile_idc: 66 Baseline, 77 Main, 100 High. */
  profile?: number
}

/** Reads the first video track of an initialization segment; undefined when it has none. */
export function readVideoTrack(init: Buffer): Mp4VideoTrack | undefined {
  const moov = boxes(init).find(box => box.type === 'moov')
  for (const trak of moov ? boxes(init, moov.body, moov.end).filter(box => box.type === 'trak') : []) {
    const tkhd = only(init, trak, 'tkhd')
    const mdia = only(init, trak, 'mdia')
    const mdhd = mdia && only(init, mdia, 'mdhd')
    const hdlr = mdia && only(init, mdia, 'hdlr')
    if (!tkhd || !mdhd || !hdlr || init.toString('latin1', hdlr.body + 8, hdlr.body + 12) !== 'vide') {
      continue
    }
    const minf = only(init, mdia, 'minf')
    const stbl = minf && only(init, minf, 'stbl')
    const stsd = stbl && only(init, stbl, 'stsd')
    // After the version, flags and entry count: the first sample entry.
    const entry = stsd && boxes(init, stsd.body + 8, stsd.end)[0]
    if (!entry || entry.end - entry.body < 78) {
      return undefined
    }
    const avcC = boxes(init, entry.body + 78, entry.end).find(box => box.type === 'avcC')
    return {
      trackId: init.readUInt32BE(tkhd.body + (init[tkhd.body] === 1 ? 20 : 12)),
      timescale: init.readUInt32BE(mdhd.body + (init[mdhd.body] === 1 ? 20 : 12)),
      format: entry.type,
      width: init.readUInt16BE(entry.body + 24),
      height: init.readUInt16BE(entry.body + 26),
      ...(avcC && { profile: init[avcC.body + 1] }),
    }
  }
  return undefined
}

// Baseline, Main and High, which HomeKit asks a recording for: all three are 8 bit and 4:2:0.
const PROFILES = new Set([66, 77, 100])
const CODECS: Record<string, string> = { hev1: 'H.265', hvc1: 'H.265', mp4v: 'MPEG-4 or MJPEG', av01: 'AV1' }

/**
 * Why the camera's own video cannot go into a recording of the size HomeKit selected, to end "The
 * camera sends …"; undefined when it can.
 */
export function copyFault(track: Mp4VideoTrack | undefined, width: number, height: number): string | undefined {
  if (!track) {
    return 'no video the plugin can read'
  }
  if (track.format !== 'avc1' && track.format !== 'avc3') {
    return `${CODECS[track.format] ?? track.format}, and recordings take H.264 only`
  }
  if (track.profile !== undefined && !PROFILES.has(track.profile)) {
    return `H.264 of a profile recordings do not take (${track.profile})`
  }
  if (track.width > width || track.height > height) {
    return `${track.width}x${track.height}, more than the ${width}x${height} HomeKit asked for`
  }
  return undefined
}

/** When a fragment's video starts, in seconds of the recording; undefined when it holds none. */
export function fragmentStart(fragment: Buffer, track: Mp4VideoTrack): number | undefined {
  const moof = boxes(fragment).find(box => box.type === 'moof')
  for (const traf of moof ? boxes(fragment, moof.body, moof.end).filter(box => box.type === 'traf') : []) {
    const tfhd = only(fragment, traf, 'tfhd')
    const tfdt = only(fragment, traf, 'tfdt')
    if (tfhd && tfdt && fragment.readUInt32BE(tfhd.body + 4) === track.trackId) {
      const time = fragment[tfdt.body] === 1 ? Number(fragment.readBigUInt64BE(tfdt.body + 4)) : fragment.readUInt32BE(tfdt.body + 4)
      return time / track.timescale
    }
  }
  return undefined
}
