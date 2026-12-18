/**
 * Fetching a camera's snapshot: an image downloaded from its address, or one frame through FFmpeg
 * (see {@link args.snapshotSource} for which). The plugin and the settings page's Test Snapshot
 * share it, so the test fetches the way HomeKit's snapshots are fetched. No Homebridge here.
 */
import { Buffer } from 'node:buffer'
import http from 'node:http'
import https from 'node:https'

import * as args from './ffmpeg/args.js'
import { FfmpegRun } from './ffmpegRunner.js'

// Give up on a snapshot after this long. HomeKit stops waiting at about the same time.
export const SNAPSHOT_TIMEOUT = 20 * 1000
// No camera snapshot comes close to this. More means the source is a video stream, not an image.
export const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024

export function fetchHttpSnapshot(url: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http

    let settled = false
    let deadline: NodeJS.Timeout | undefined
    let request: http.ClientRequest | undefined
    const finish = (error?: Error, snapshot?: Buffer): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadline)
      if (error) {
        request?.destroy()
        reject(error)
      } else {
        resolve(snapshot!)
      }
    }
    // A total time limit: a camera that sends slowly, or a video stream instead of an image,
    // would never trip a timeout that only watches for a silent connection.
    deadline = setTimeout(() => {
      finish(new Error(`Fetching the snapshot did not finish within ${SNAPSHOT_TIMEOUT / 1000} seconds.`))
    }, SNAPSHOT_TIMEOUT)

    request = client.get(url, { headers: { Accept: 'image/*' } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        finish(new Error(`Failed to fetch snapshot, HTTP status: ${response.statusCode}`))
        return
      }

      const chunks: Array<Buffer> = []
      let length = 0
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
        length += chunk.length
        if (length > MAX_SNAPSHOT_BYTES) {
          finish(new Error(`The snapshot is larger than ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MB. Check stillImageSource.`))
        }
      })
      response.on('error', (error: Error) => finish(new Error(`HTTP snapshot error: ${error.message}`)))
      response.on('end', () => {
        const snapshot = Buffer.concat(chunks)
        const type = response.headers['content-type'] ?? ''
        // Some cameras label their JPEG wrongly, so a JPEG signature also counts.
        const isJpeg = snapshot.length > 2 && snapshot[0] === 0xFF && snapshot[1] === 0xD8
        if (snapshot.length === 0) {
          finish(new Error('Failed to fetch snapshot: empty response'))
        } else if (!type.startsWith('image/') && !isJpeg) {
          finish(new Error(`The snapshot URL did not return an image (Content-Type: ${type || 'none'}).`))
        } else {
          finish(undefined, snapshot)
        }
      })
    })

    request.on('error', (error: NodeJS.ErrnoException) => {
      const certificate = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(error.code ?? '')
      finish(new Error(`HTTP snapshot error: ${error.message}${certificate
        ? '. The camera\'s certificate could not be verified. FFmpeg does not check it: write stillImageSource as "-i <URL>" to fetch it with FFmpeg.'
        : ''}`))
    })
  })
}

export interface FfmpegSnapshotOptions {
  path: string
  /** FFmpeg's input options, with `-i`. */
  input: string
  snapFilter?: string
  onStderrLine?: (line: string) => void
}

export function fetchFfmpegSnapshot(options: FfmpegSnapshotOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const run = new FfmpegRun({
      path: options.path,
      args: args.snapshot(options.input, options.snapFilter),
      onStderrLine: options.onStderrLine,
    })
    const ffmpeg = run.process

    let failure: string | undefined
    const fail = (message: string): void => {
      failure ??= message
      run.kill()
    }
    // A camera that stops answering would otherwise hold every later snapshot.
    const deadline = setTimeout(fail, SNAPSHOT_TIMEOUT, `Fetching the snapshot did not finish within ${SNAPSHOT_TIMEOUT / 1000} seconds.`)

    const snapshotChunks: Array<Buffer> = []
    let snapshotLength = 0
    ffmpeg.stdout!.on('data', (data: Buffer) => {
      snapshotChunks.push(data)
      snapshotLength += data.length
      if (snapshotLength > MAX_SNAPSHOT_BYTES) {
        fail(`The snapshot is larger than ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MB. Check stillImageSource.`)
      }
    })
    run.exited.then(({ error }) => {
      clearTimeout(deadline)
      if (error) {
        reject(new Error(`FFmpeg process creation failed: ${error.message}`))
      } else if (!failure && snapshotLength > 0) {
        resolve(Buffer.concat(snapshotChunks))
      } else {
        reject(new Error(failure ?? 'Failed to fetch snapshot.'))
      }
    })
  })
}
