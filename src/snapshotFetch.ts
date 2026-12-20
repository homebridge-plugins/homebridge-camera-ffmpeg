/**
 * Fetching a camera's snapshot through FFmpeg: one frame of its video or of `stillImageSource` in
 * FFmpeg's form, and the camera's own snapshot with `videoFilter` applied. The camera's own snapshot
 * is downloaded in snapshotDownload.ts. The plugin and the settings page's Test Snapshot share
 * both, so the test fetches the way HomeKit's snapshots are fetched. No Homebridge here.
 */
import { Buffer } from 'node:buffer'

import * as args from './ffmpeg/args.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { MAX_SNAPSHOT_BYTES, SNAPSHOT_TIMEOUT } from './snapshotDownload.js'

export { MAX_SNAPSHOT_BYTES, SNAPSHOT_TIMEOUT } from './snapshotDownload.js'

export interface FfmpegSnapshotOptions {
  path: string
  /** FFmpeg's input options, with `-i`. */
  input: string
  snapFilter?: string
  onStderrLine?: (line: string) => void
  /** Stops FFmpeg, failing the fetch, when it aborts: nobody waits for the snapshot any more. */
  signal?: AbortSignal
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
    const abandoned = (): void => fail('No one waits for this snapshot any more.')
    options.signal?.addEventListener('abort', abandoned, { once: true })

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
      options.signal?.removeEventListener('abort', abandoned)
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

// Filtering one picture the plugin already has takes a fraction of a second.
export const FILTER_TIMEOUT = 10 * 1000

export interface FilterSnapshotOptions {
  path: string
  image: Buffer
  /** The filters and the size, in one -filter:v. */
  filter: string
  onStderrLine?: (line: string) => void
}

/**
 * The camera's own snapshot through `videoFilter` and the size asked, in one FFmpeg that reads it on
 * stdin: FFmpeg opens nothing on the network. Rejects when FFmpeg gives no picture, so that an
 * unfiltered one is never sent for a filtered one.
 */
export function filterSnapshot(options: FilterSnapshotOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // The picture is on stdin, where a "q" to stop would land in it.
    const run = new FfmpegRun({ path: options.path, args: args.resizeSnapshot(options.filter), quitOnStdin: false, onStderrLine: options.onStderrLine })
    let failure: string | undefined
    const deadline = setTimeout(() => {
      failure = `Filtering the snapshot did not finish within ${FILTER_TIMEOUT / 1000} seconds.`
      run.kill()
    }, FILTER_TIMEOUT)
    const chunks: Array<Buffer> = []
    run.process.stdout!.on('data', (data: Buffer) => {
      chunks.push(data)
    })
    run.exited.then(({ error }) => {
      clearTimeout(deadline)
      const image = Buffer.concat(chunks)
      if (error) {
        reject(new Error(`FFmpeg process creation failed: ${error.message}`))
      } else if (!failure && image.length > 0) {
        resolve(image)
      } else {
        reject(new Error(failure ?? 'FFmpeg gave no filtered snapshot.'))
      }
    })
    // FFmpeg can exit before it reads all of stdin; the runner keeps that EPIPE from crashing Homebridge.
    run.process.stdin!.end(options.image)
  })
}
