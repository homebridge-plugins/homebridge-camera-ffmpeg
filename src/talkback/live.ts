/**
 * Talking back during a live view, through a camera the plugin talks to itself. The camera's
 * speaker is opened in the background, so that the video never waits for it; once it is open,
 * an FFmpeg turns the Home app's microphone into the G.711 the speaker takes, and its stdout goes
 * to the speaker. When talking fails, at the start or later, the log says so in one line and the
 * video goes on.
 */
import type { TalkbackTarget, TalkbackType } from '../config/talkback.js'
import type { Logger } from '../logger.js'
import type { TalkbackFailureKind, TalkbackSink } from './sink.js'

import { ReturnAudioProcess } from '../ffmpeg.js'
import { returnTalkback } from '../ffmpeg/args.js'
import { openTalkback } from './open.js'
import { TalkbackFailure } from './sink.js'
import { hostPort } from './socket.js'

export interface LiveTalkbackOptions {
  cameraName: string
  log: Logger
  videoProcessor: string
  target: TalkbackTarget
  /** Whether HomeKit sends the microphone as Opus rather than AAC-ELD. */
  opus: boolean
  /** HomeKit's description of the microphone's stream, for FFmpeg's stdin. */
  sdp: string
  /** FFmpeg's input, when the stream comes otherwise than HomeKit's SRTP: see returnTalkback(). */
  input?: Array<string>
  /** Hears when FFmpeg has started, once the camera's speaker is open, so the voice can be sent. */
  onListening?: () => void
  /** `debugReturn`: FFmpeg's every line, and each step of talking to the camera. */
  debug?: boolean
  /** The talk-back before this one, which must have let the speaker go first. */
  after?: Promise<void>
}

/** What each kind of failure means, for the one line the log gets. */
function failureText(kind: TalkbackFailureKind, type: TalkbackType, at: string): string {
  switch (kind) {
    case 'unreachable':
      return `nothing answered at ${at}, or the connection broke`
    case 'timeout':
      return `the camera at ${at} took too long to answer`
    case 'auth':
      return 'the camera refused the user name or password'
    case 'unsupported':
      return {
        'onvif': 'the camera has no ONVIF audio backchannel, or none in G.711',
        'tplink': 'the camera did not take talk-back over MULTITRANS; older firmware takes the type tplink-streamd',
        'tplink-streamd': 'the camera did not take talk-back on its port 8800; newer firmware takes the type tplink',
        'hikvision': 'the camera refused two-way audio on this channel, or uses a codec other than G.711',
      }[type]
  }
}

/** One talk-back session: open with the live view's start, and closed with its stop. */
export class LiveTalkback {
  /** Settles once the speaker is let go after stop(), or was never taken. Never rejects. */
  readonly closed: Promise<void>
  private stopped = false
  private onStop?: () => void
  private process?: ReturnAudioProcess
  private drops = 0
  private readonly label: string

  constructor(private readonly options: LiveTalkbackOptions) {
    this.label = `${options.cameraName}] [Two-way`
    const stopping = new Promise<void>((resolve) => {
      this.onStop = resolve
    })
    this.closed = this.run(stopping).catch((error: unknown) => {
      // Not expected: whatever happened, the live view goes on.
      options.log.debug(`Talking back: ${error instanceof Error ? error.message : String(error)}`, this.label, options.debug)
    })
  }

  /** Ends talking back: the speaker is let go, also when it is still opening. */
  stop(): void {
    this.stopped = true
    this.process?.stop()
    this.onStop?.()
  }

  private debug = (message: string): void => {
    this.options.log.debug(message, this.label, true)
  }

  private async run(stopping: Promise<void>): Promise<void> {
    const { target, log } = this.options
    await this.options.after
    if (this.stopped) {
      return
    }
    log.debug(`Talking back to a ${target.type} camera at ${hostPort(target.host, target.port)}`, this.label, this.options.debug)
    let sink: TalkbackSink
    try {
      sink = await openTalkback(target, { onError: failure => this.failed(failure, true), debug: this.options.debug ? this.debug : undefined })
    } catch (error) {
      if (!this.stopped) {
        this.failed(error instanceof TalkbackFailure ? error : new TalkbackFailure('unreachable', 'Connecting to the camera failed.'), false)
      }
      return
    }
    if (!this.stopped) {
      log.debug(`The camera's speaker is open: ${sink.codec}`, this.label, this.options.debug)
      this.process = new ReturnAudioProcess({
        label: this.label,
        videoProcessor: this.options.videoProcessor,
        args: returnTalkback(this.options.opus, sink.codec, this.options.debug, this.options.input),
        sdp: this.options.sdp,
        log,
        debug: this.options.debug,
        // Read all the time, also once the speaker is lost, so that FFmpeg never waits on it.
        onStdout: chunk => sink.write(chunk),
        // FFmpeg is gone, and with it the sound: let the speaker go for the next viewer.
        onExit: () => void sink.close(),
      })
      this.options.onListening?.()
      await stopping
    }
    this.process?.stop()
    await sink.close()
  }

  /** The one line a failure gets. A TP-Link camera that dropped the connection is connected again. */
  private failed(failure: TalkbackFailure, open: boolean): void {
    const { target, log } = this.options
    const retrying = open && (target.type === 'tplink' || target.type === 'tplink-streamd') && failure.kind !== 'auth'
    log.debug(`Talking back: ${failure.message}`, this.label, this.options.debug)
    if (this.stopped) {
      return
    }
    if (retrying) {
      if (this.drops++ === 0) {
        log.warn(`Talking back: the camera at ${hostPort(target.host, target.port)} dropped the talk connection (${failure.kind}); connecting again.`, this.label)
      }
      return
    }
    log.warn(`Talking back failed (${failure.kind}): ${failureText(failure.kind, target.type, hostPort(target.host, target.port))}. The video goes on without it.`, this.label)
  }
}
