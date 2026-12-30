/**
 * The camera's own snapshot address in `stillImageSource`, which the plugin downloads itself (see
 * snapshotDownload.ts) before it asks FFmpeg: a plain http or https address, or FFmpeg's form of one
 * that only reads one picture, such as `-i http://camera/snap.jpg`, as the camera catalogue and the
 * settings page before 4.5.0 wrote it.
 *
 * Runs in the browser too, for the settings page. Keep it free of Node and Homebridge imports.
 */
import { splitArgs } from './splitArgs.js'

/** A plain http or https address, with nothing else. */
export const PLAIN_ADDRESS = /^https?:\/\/\S+$/

const NUMBER = /^\d+(?:\.\d+)?$/
const SIZE = /^\d+[KMG]?$/i
const RATE = /^\d+(?:[./]\d+)?$/

/**
 * The options FFmpeg's form may have beside its one `-i`, each with what its value may be: they
 * only say how FFmpeg reads one picture, so the picture is the same without them.
 * - `-f mjpeg`, `-f image2`: the format of the picture;
 * - `-analyzeduration`, `-probesize`: how much FFmpeg reads before it decides the format;
 * - `-vframes 1`, `-frames:v 1`: one picture, which the plugin asks for anyway;
 * - `-r`: the frame rate of the picture written, one picture either way;
 * - `-re`, without a value: read at the input's own pace, which changes nothing for one picture.
 */
const ALLOWED: ReadonlyMap<string, RegExp | null> = new Map([
  ['-f', /^(?:mjpeg|image2)$/],
  ['-analyzeduration', NUMBER],
  ['-probesize', SIZE],
  ['-vframes', /^1$/],
  ['-frames:v', /^1$/],
  ['-r', RATE],
  ['-re', null],
])

/**
 * The address in `stillImageSource` in FFmpeg's form, when its only input is one http or https
 * address and every other option is one of ALLOWED; undefined for anything else, which FFmpeg reads
 * as before. The address keeps the user name and password it holds, for the plugin to sign in with.
 */
export function ffmpegFormAddress(still: string): string | undefined {
  const args = splitArgs(still)
  let address: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-i') {
      const input = args[i + 1]
      if (address !== undefined || input === undefined || !PLAIN_ADDRESS.test(input)) {
        return undefined
      }
      address = input
      i += 1
      continue
    }
    if (!ALLOWED.has(arg)) {
      return undefined
    }
    const value = ALLOWED.get(arg)
    if (value) {
      const given = args[i + 1]
      if (given === undefined || !value.test(given)) {
        return undefined
      }
      i += 1
    }
  }
  return address
}

/** How `stillImageSource` names the camera's own snapshot, if it does. */
export interface StillAddress {
  address: string
  /** `plain`, an address alone; `ffmpeg`, FFmpeg's form of one, which FFmpeg fetches as it is written when the plugin cannot. */
  form: 'plain' | 'ffmpeg'
}

/** The camera's own snapshot address in `stillImageSource`, plain or in FFmpeg's form. */
export function stillAddress(stillImageSource: unknown): StillAddress | undefined {
  if (typeof stillImageSource !== 'string') {
    return undefined
  }
  const still = stillImageSource.trim()
  if (still === '') {
    return undefined
  }
  if (PLAIN_ADDRESS.test(still)) {
    return { address: still, form: 'plain' }
  }
  const address = ffmpegFormAddress(still)
  return address ? { address, form: 'ffmpeg' } : undefined
}
