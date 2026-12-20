/**
 * Test Snapshot: the camera's snapshot, fetched as the plugin fetches it for HomeKit (the camera's
 * own address downloaded and signed in to, or FFmpeg; the same limits), at full size. It says how
 * long that took, how big the picture is and how it came, which is what to look at when HomeKit
 * shows an old or no picture.
 */
import type { VideoConfig } from '../../settings.js'
import type { SnapshotFetchedBy, SnapshotTestAnswer } from '../protocol.js'

import { Buffer } from 'node:buffer'

import { addressSignIn } from '../../cameraSnapshot.js'
import { snapshotSource, softwareVideoFilters } from '../../ffmpeg/args.js'
import { redactCredentials } from '../../logger.js'
import { downloadSnapshot, SnapshotDownloadError } from '../../snapshotDownload.js'
import { fetchFfmpegSnapshot, filterSnapshot } from '../../snapshotFetch.js'
import { sourceHost } from './failures.js'

export class SnapshotRequestError extends Error {}

/** Width and height from a JPEG's frame header, without decoding it. */
export function jpegSize(data: Uint8Array): { width: number, height: number } | undefined {
  if (data[0] !== 0xFF || data[1] !== 0xD8) {
    return undefined
  }
  let i = 2
  while (i + 8 < data.length) {
    if (data[i] !== 0xFF) {
      return undefined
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
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { height: (data[i + 5]! << 8) | data[i + 6]!, width: (data[i + 7]! << 8) | data[i + 8]! }
    }
    if (marker === 0xDA || marker === 0xD9) {
      return undefined
    }
    i += 2 + ((data[i + 2]! << 8) | data[i + 3]!)
  }
  return undefined
}

function imageType(data: Buffer): string {
  if (data[0] === 0xFF && data[1] === 0xD8) {
    return 'image/jpeg'
  }
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]))) {
    return 'image/png'
  }
  return 'application/octet-stream'
}

function readBody(body: unknown): { videoConfig: VideoConfig, onvif?: unknown } {
  const request = body as { videoConfig?: unknown, onvif?: unknown } | undefined
  const videoConfig = request?.videoConfig as Record<string, unknown> | undefined
  if (!videoConfig || typeof videoConfig !== 'object') {
    throw new SnapshotRequestError('Test Snapshot needs the camera\'s videoConfig.')
  }
  const source = videoConfig.stillImageSource || videoConfig.source
  if (typeof source !== 'string' || source.trim() === '') {
    throw new SnapshotRequestError('This camera has no video source to take a snapshot from.')
  }
  return { videoConfig: videoConfig as VideoConfig, onvif: request?.onvif }
}

export interface SnapshotTestOptions {
  ffmpegPath: () => Promise<string>
  now?: () => number
}

/**
 * A second click while a test of the same snapshot runs gets that test's answer; another camera,
 * or a changed source, gets its own.
 */
export class SnapshotTester {
  private readonly running = new Map<string, Promise<SnapshotTestAnswer>>()

  constructor(private readonly options: SnapshotTestOptions) {}

  test(body: unknown): Promise<SnapshotTestAnswer> {
    const { videoConfig, onvif } = readBody(body)
    const key = JSON.stringify([videoConfig.source, videoConfig.stillImageSource, videoConfig.videoFilter, onvif])
    let running = this.running.get(key)
    if (!running) {
      running = this.take(videoConfig, onvif).finally(() => this.running.delete(key))
      this.running.set(key, running)
    }
    return running
  }

  private async take(videoConfig: VideoConfig, onvif: unknown): Promise<SnapshotTestAnswer> {
    const now = this.options.now ?? (() => performance.now())
    const snapFilter = softwareVideoFilters(videoConfig.videoFilter)
    const source = snapshotSource(videoConfig)
    const started = now()
    const failed = (how: SnapshotFetchedBy, host: string | undefined, error: unknown, line?: string): SnapshotTestAnswer => ({
      ok: false,
      ms: Math.round(now() - started),
      how,
      host,
      error: redactCredentials(error instanceof Error ? error.message : String(error)),
      ...(line ? { line: redactCredentials(line) } : {}),
    })
    let input: string
    let handedOver: string | undefined
    if ('address' in source) {
      // The camera's own snapshot, as the plugin takes it: downloaded, then through videoFilter.
      const host = sourceHost(source.address)
      try {
        const downloaded = await downloadSnapshot(source.address, { signIn: addressSignIn(source.address, onvif) })
        const image = snapFilter ? await filterSnapshot({ path: await this.options.ffmpegPath(), image: downloaded.image, filter: snapFilter }) : downloaded.image
        return this.answer(image, now() - started, 'address', host, downloaded.auth)
      } catch (error) {
        if (!(error instanceof SnapshotDownloadError) || (error.kind !== 'not-jpeg' && error.kind !== 'certificate')) {
          return failed('address', host, error)
        }
        // Not the camera's snapshot: FFmpeg fetches the address, as the plugin then does.
        handedOver = redactCredentials(error.message)
        input = `-i ${source.address}`
      }
    } else {
      input = source.ffmpegInput
    }
    const how: SnapshotFetchedBy = videoConfig.stillImageSource ? 'ffmpeg' : 'stream'
    const host = sourceHost(input)
    const lines: Array<string> = []
    try {
      const image = await fetchFfmpegSnapshot({
        path: await this.options.ffmpegPath(),
        input,
        snapFilter,
        onStderrLine: line => line.trim() && lines.push(line),
      })
      return { ...this.answer(image, now() - started, how, host), ...(handedOver && { handedOver }) }
    } catch (error) {
      return { ...failed(how, host, error, lines.at(-1)), ...(handedOver && { handedOver }) }
    }
  }

  private answer(image: Buffer, ms: number, how: SnapshotFetchedBy, host: string | undefined, auth?: 'basic' | 'digest'): SnapshotTestAnswer {
    return { ok: true, ms: Math.round(ms), how, host, ...(auth && { auth }), image: image.toString('base64'), type: imageType(image), bytes: image.length, ...jpegSize(image) }
  }
}
