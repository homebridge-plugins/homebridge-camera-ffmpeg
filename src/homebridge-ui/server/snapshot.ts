/**
 * Test Snapshot: the camera's snapshot, fetched as the plugin fetches it for HomeKit (the camera's
 * own address downloaded and signed in to, the one a camera linked to ONVIF gives, or FFmpeg; the
 * same limits), at full size. It says how
 * long that took, how big the picture is and how it came, which is what to look at when HomeKit
 * shows an old or no picture.
 */
import type { OnvifClient } from '../../onvif/client.js'
import type { VideoConfig } from '../../settings.js'
import type { SnapshotFetchedBy, SnapshotTestAnswer } from '../protocol.js'

import { Buffer } from 'node:buffer'

import { addressSignIn, ffmpegAddress, handsToFfmpeg, onHost, onvifHost, onvifSignIn, withholdsSignIn } from '../../cameraSnapshot.js'
import { snapshotSource, softwareVideoFilters } from '../../ffmpeg/args.js'
import { jpegSize } from '../../jpeg.js'
import { redactCredentials } from '../../logger.js'
import { findOnvifSnapshot, UnusableSnapshotAddress, wantsOnvifSnapshot } from '../../onvif/snapshotLookup.js'
import { downloadSnapshot, SnapshotDownloadError } from '../../snapshotDownload.js'
import { fetchFfmpegSnapshot, filterSnapshot } from '../../snapshotFetch.js'
import { sourceHost } from './failures.js'

export { jpegSize }

export class SnapshotRequestError extends Error {}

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
  /** Asks a camera linked to ONVIF for its snapshot address, as the plugin does. */
  client?: OnvifClient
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
    let fellBack: string | undefined
    if (!videoConfig.stillImageSource?.trim() && this.options.client && wantsOnvifSnapshot({ videoConfig, onvif })) {
      // The picture address the camera gives through ONVIF, as the plugin takes it once it works.
      const password = onvifSignIn(onvif)?.password
      const hide = (message: string): string => redactCredentials(password ? message.split(password).join('***') : message)
      let found: string | undefined
      try {
        found = await findOnvifSnapshot(this.options.client, onvif)
      } catch (error) {
        fellBack = error instanceof UnusableSnapshotAddress ? error.message : hide(`The camera could not be asked for its picture address through ONVIF: ${(error as Error).message}`)
      }
      if (found && !onHost(found, onvifHost(onvif))) {
        // As the plugin takes it: only on the camera's ONVIF host, where its sign-in may go.
        fellBack = `The picture address the camera gives through ONVIF is not on the host of its ONVIF address, so it is not used.`
      } else if (found) {
        try {
          const signIn = addressSignIn(found, onvif)
          const downloaded = await downloadSnapshot(found, { ...(signIn && { signIn }), sameHost: true })
          const image = snapFilter ? await filterSnapshot({ path: await this.options.ffmpegPath(), image: downloaded.image, filter: snapFilter }) : downloaded.image
          return this.answer(image, now() - started, 'onvif', sourceHost(found), downloaded.auth)
        } catch (error) {
          fellBack = hide(`The picture address the camera gives through ONVIF, at ${sourceHost(found) ?? 'the camera'}, did not give a picture: ${(error as Error).message}`)
        }
      } else if (!fellBack) {
        fellBack = 'The camera gives no picture address through ONVIF.'
      }
    }
    if ('address' in source) {
      // The camera's own snapshot, as the plugin takes it: downloaded, then through videoFilter.
      const host = sourceHost(source.address)
      // FFmpeg's form signs in only with the user name and password in its address.
      const signIn = source.form === 'plain' ? addressSignIn(source.address, onvif) : undefined
      try {
        const downloaded = await downloadSnapshot(source.address, { signIn })
        const image = snapFilter ? await filterSnapshot({ path: await this.options.ffmpegPath(), image: downloaded.image, filter: snapFilter }) : downloaded.image
        return this.answer(image, now() - started, 'address', host, downloaded.auth)
      } catch (error) {
        if (!(error instanceof SnapshotDownloadError) || !handsToFfmpeg(error, source.form, source.address)) {
          return failed('address', host, error)
        }
        if (withholdsSignIn(error, source.address, signIn)) {
          // The plugin sends the camera's ONVIF password nowhere nothing protects it.
          fellBack = redactCredentials(error.message)
          input = videoConfig.source!
        } else {
          // Not the camera's snapshot: FFmpeg fetches it, as the plugin then does; FFmpeg's form as written.
          handedOver = redactCredentials(error.message)
          input = source.form === 'plain' ? `-i ${ffmpegAddress(source.address, onvif)}` : videoConfig.stillImageSource!.trim()
        }
      }
    } else {
      input = source.ffmpegInput
    }
    const how: SnapshotFetchedBy = videoConfig.stillImageSource && !fellBack ? 'ffmpeg' : 'stream'
    const host = sourceHost(input)
    const lines: Array<string> = []
    try {
      const image = await fetchFfmpegSnapshot({
        path: await this.options.ffmpegPath(),
        input,
        snapFilter,
        onStderrLine: line => line.trim() && lines.push(line),
      })
      return { ...this.answer(image, now() - started, how, host), ...(handedOver && { handedOver }), ...(fellBack && { fellBack }) }
    } catch (error) {
      return { ...failed(how, host, error, lines.at(-1)), ...(handedOver && { handedOver }), ...(fellBack && { fellBack }) }
    }
  }

  private answer(image: Buffer, ms: number, how: SnapshotFetchedBy, host: string | undefined, auth?: 'basic' | 'digest'): SnapshotTestAnswer {
    return { ok: true, ms: Math.round(ms), how, host, ...(auth && { auth }), image: image.toString('base64'), type: imageType(image), bytes: image.length, ...jpegSize(image) }
  }
}
