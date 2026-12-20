import type { Buffer } from 'node:buffer'

import type { TierStream } from '@homebridge/hap-nodejs'

import type { PlannedTier } from '../config/modernForm.js'
import type { Logger } from '../logger.js'
import type { VideoConfig } from '../settings.js'

import { StderrLog } from '../ffmpeg.js'
import { copyTier } from '../ffmpeg/args.js'
import { FfmpegRun } from '../ffmpegRunner.js'
import { redactCredentials } from '../logger.js'

/**
 * What produces one tier's stream for HomeKit's newer camera form, while HomeKit wants it. HAP-NodeJS
 * calls start for each demand of the tier, and ends the demand itself, releasing what the start
 * registered on the stream: a source registers its own stop with `stream.defer`.
 *
 * This version passes the camera's H.265 through ({@link FfmpegTierSource} with {@link copyTierCommand}).
 * A source that encodes, or reads a hardware encoder, is another command for the same class, or
 * another class of this interface, chosen by the tier's `production`.
 */
export interface TierSource {
  /**
   * Starts the tier's stream: writes it to `stream` as fragmented MP4, and fails it with a reason when
   * it ends on its own.
   */
  start: (stream: TierStream, signal: AbortSignal) => void | Promise<void>
}

/** The FFmpeg command for one start of a tier; `sound` is whether that stream must carry the camera's sound. */
export type TierCommand = (sound: boolean) => Array<string>

/** The command of a tier passed through from the camera's stream. */
export function copyTierCommand(videoConfig: VideoConfig, tier: PlannedTier): TierCommand {
  const main = tier.stream === 'source'
  return sound => copyTier({
    input: videoConfig[tier.stream] ?? '',
    // mapvideo and mapaudio name streams of source; the small stream's are its first.
    mapvideo: main ? videoConfig.mapvideo : undefined,
    mapaudio: main ? videoConfig.mapaudio : undefined,
    fps: tier.fps,
    sound: sound && videoConfig.audio === true,
    debug: videoConfig.debug,
  })
}

export interface FfmpegTierSourceOptions {
  /** The camera's name, for the log. */
  cameraName: string
  log: Logger
  videoProcessor: string
  tier: PlannedTier
  command: TierCommand
  debug?: boolean
}

/** How a tier is named in the log: its ID, size and use. */
export function tierLabel(tier: PlannedTier): string {
  const use = tier.use === 'both' ? 'live view and recording' : tier.use === 'record' ? 'recording' : 'live view'
  return `Tier ${tier.id} (${tier.width}x${tier.height}, ${use})`
}

/**
 * A tier made by one FFmpeg, which runs from the demand's start to its end. When FFmpeg ends on its
 * own, the tier is failed with FFmpeg's last error, and HAP-NodeJS asks for it again at growing
 * waits: the first failure is logged as an error, the ones after it with debug, until the tier
 * streams again.
 */
export class FfmpegTierSource implements TierSource {
  private failing = false

  constructor(private readonly options: FfmpegTierSourceOptions) {}

  start(stream: TierStream): void {
    const { cameraName, log, videoProcessor, tier, debug } = this.options
    const label = tierLabel(tier)
    const args = this.options.command(stream.tier.sound)
    log.debug(`${label} started for ${stream.reason === 'view' ? 'a live view' : stream.reason === 'recording' ? 'a recording' : 'HomeKit, which keeps it running'}. Command: ${videoProcessor} ${args.join(' ')}`, cameraName, debug)

    const stderr = new StderrLog(cameraName, log, debug === true, 'debug for this camera')
    const run = new FfmpegRun({ path: videoProcessor, args, stdin: false, onStderrLine: line => stderr.line(line) })
    stream.defer(() => run.stop())
    let streamed = false
    run.process.stdout!.on('data', (chunk: Buffer) => {
      if (!streamed) {
        streamed = true
        this.failing = false
      }
      stream.write(chunk)
    })
    void run.exited.then(({ code, signal, error }) => {
      if (run.stopping) {
        log.debug(`${label} stopped.`, cameraName, debug)
        return
      }
      const reason = error
        ? `FFmpeg could not be started: ${error.message}`
        : `FFmpeg exited with code ${code} and signal ${signal}${stderr.lastError ? `: ${stderr.lastError}` : ''}`
      if (this.failing) {
        log.debug(`${label} failed again. ${reason}`, cameraName, debug)
      } else if (error) {
        log.error(`${label} failed. ${reason}`, cameraName)
      } else {
        stderr.exited(code, signal, `. ${label} failed; HomeKit asks for it again.`)
      }
      this.failing = true
      // HAP-NodeJS reports the reason on the camera's problem channel, which its own logging may print.
      stream.fail(redactCredentials(reason))
    })
  }
}
