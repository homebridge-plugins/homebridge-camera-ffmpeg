/**
 * Talking back to a camera in HomeKit's newer form. HAP-NodeJS hands the plugin each viewer who
 * talks, at home or from away, and a web page that shows the camera in insecure mode, as a talker
 * with packets of its voice: plain RTP, Opus on payload type 110. The plugin plays one voice at a
 * time through the camera's speaker, by the same routes as the standard form: an FFmpeg with
 * `returnAudioTarget`, or a camera the plugin talks to itself (`talkback`), each reading the voice
 * as SRTP that the plugin sends it on this machine, with a key of the talker's.
 */
import type { Buffer } from 'node:buffer'
import type { Socket } from 'node:dgram'

import type { TalkbackSink, Talker } from '@homebridge/hap-nodejs'

import type { TalkbackRoute } from '../config/talkback.js'
import type { Logger } from '../logger.js'
import type { VideoConfig } from '../settings.js'

import { createSocket } from 'node:dgram'

import { pickPort } from 'pick-port'

import { ReturnAudioProcess } from '../ffmpeg.js'
import { returnAudio, talkbackRtpInput, talkbackRtpSdp } from '../ffmpeg/args.js'
import { LiveTalkback } from '../talkback/live.js'
import { newSrtpKey, SrtpSender } from './srtp.js'

/** The payload type of every packet of a talker's voice: HAP-NodeJS's TALKBACK_PAYLOAD_TYPE. */
export const TALKBACK_PAYLOAD_TYPE = 110

/**
 * How long the viewer who has the speaker must have sent nothing before another who talks takes
 * it: a viewer at home sends only while its talk button is held, and one from away stops when its
 * talking is switched off.
 */
export const FLOOR_IDLE_MS = 2000

/** How long FFmpeg gets to start listening before the voice that came meanwhile is sent to it. */
export const ROUTE_WARMUP_MS = 200

/** The most packets kept while the route starts, the newest: a second or more of voice. */
export const MAX_QUEUED_PACKETS = 50

/** A talk-back route the camera has: FFmpeg output options, or a camera the plugin talks to itself. */
export type SpeakerRoute = Extract<TalkbackRoute, { way: 'ffmpeg' | 'built-in' }>

/** Whether a packet is RTP carrying the voice, by its version and its payload type, its marker bit aside. */
export function isTalkbackPacket(packet: Buffer): boolean {
  return packet.length > 12 && packet[0]! >> 6 === 2 && (packet[1]! & 0x7F) === TALKBACK_PAYLOAD_TYPE
}

/** Where one talker's voice goes while it has the camera's speaker. */
export interface VoiceRoute {
  /** Takes one packet of the voice, as HAP-NodeJS hands it. */
  write: (packet: Buffer) => void
  /** Lets the speaker go. */
  close: () => void
  /** Settles once the speaker is let go after close(). Never rejects. */
  readonly closed: Promise<void>
}

/** Opens a route for a talker, once the route before it, `after`, has let the speaker go. */
export type OpenVoiceRoute = (after: Promise<void>) => VoiceRoute

export interface ModernSpeakerOptions {
  cameraName: string
  log: Logger
  /** `debugReturn`. */
  debug?: boolean
  open: OpenVoiceRoute
}

interface TalkerState {
  /** When its last packet came. */
  last: number
  /** Whether the log has said that another viewer has the speaker. */
  told: boolean
}

/**
 * The camera's speaker: one voice at a time. A talker takes the speaker with its first packet when
 * nobody has it, or when the viewer who has it has sent nothing for FLOOR_IDLE_MS, and keeps it
 * until its talk ends, as HAP-NodeJS says, or another takes it so. Every talker is given a sink,
 * since HAP-NodeJS never asks again for a talker it was refused: one that waits is not heard.
 */
export class ModernSpeaker {
  private holder?: TalkerState
  private route?: VoiceRoute
  private lastClosed: Promise<void> = Promise.resolve()
  private stopped = false

  constructor(private readonly options: ModernSpeakerOptions) {}

  /** HAP-NodeJS's talkbackStarted: the talker's sink, which never declines. */
  talkerStarted(talker: Talker): TalkbackSink {
    const state: TalkerState = { last: 0, told: false }
    talker.defer(() => this.ended(state))
    return { write: packet => this.packet(state, packet) }
  }

  /** Lets the speaker go, when Homebridge shuts down; a later talker is not heard. */
  stop(): void {
    this.stopped = true
    this.release()
  }

  private packet(state: TalkerState, packet: Buffer): void {
    if (this.stopped || !isTalkbackPacket(packet)) {
      return
    }
    const now = Date.now()
    state.last = now
    if (this.holder !== state) {
      if (this.holder && now - this.holder.last < FLOOR_IDLE_MS) {
        if (!state.told) {
          state.told = true
          this.debug('Another viewer has the camera\'s speaker, so this one is not heard until that one stops talking.')
        }
        return
      }
      this.debug(this.holder ? 'The viewer who had the camera\'s speaker stopped talking; another viewer takes it.' : 'A viewer talks through the camera\'s speaker.')
      this.release()
      this.holder = state
      this.route = this.options.open(this.lastClosed)
    }
    this.route!.write(packet)
  }

  private ended(state: TalkerState): void {
    if (this.holder === state) {
      this.debug('The viewer who had the camera\'s speaker is gone; the speaker is let go.')
      this.release()
    }
  }

  private release(): void {
    if (this.route) {
      this.route.close()
      this.lastClosed = this.route.closed
    }
    this.route = undefined
    this.holder = undefined
  }

  private debug(message: string): void {
    this.options.log.debug(message, this.options.cameraName, this.options.debug)
  }
}

export interface FfmpegVoiceRouteOptions {
  cameraName: string
  log: Logger
  videoProcessor: string
  videoConfig: VideoConfig
  route: SpeakerRoute
  /** The route before this one, which must have let the camera's speaker go first. */
  after: Promise<void>
  /** The SRTP master key and salt, base64; a new random one when left out, as it always is but in tests. */
  srtpKey?: string
}

/**
 * A talker's voice through the camera's speaker, by the route the camera has: an FFmpeg with
 * returnAudioTarget, or a camera the plugin talks to itself through LiveTalkback, whose FFmpeg
 * starts once the camera's speaker is open. Either FFmpeg reads the voice as SRTP on a port of this
 * machine, where each packet is sent as it comes, from 127.0.0.1, and those that come while it
 * starts are kept.
 */
export class FfmpegVoiceRoute implements VoiceRoute {
  readonly closed: Promise<void>
  private resolveClosed!: () => void
  private port?: number
  private socket?: Socket
  private queue: Array<Buffer> = []
  private listening = false
  private stopped = false
  private failed = false
  private warmup?: NodeJS.Timeout
  private process?: ReturnAudioProcess
  private talkback?: LiveTalkback
  private readonly srtpKey: string
  private readonly srtp: SrtpSender

  constructor(private readonly options: FfmpegVoiceRouteOptions) {
    this.srtpKey = options.srtpKey ?? newSrtpKey()
    this.srtp = new SrtpSender(this.srtpKey)
    this.closed = new Promise((resolve) => {
      this.resolveClosed = resolve
    })
    void this.open().catch((error: unknown) => {
      this.failed = true
      options.log.error(`Talking back failed: ${error instanceof Error ? error.message : String(error)}`, options.cameraName)
    })
  }

  write(packet: Buffer): void {
    if (this.stopped || this.failed) {
      return
    }
    if (this.listening) {
      this.send(packet)
      return
    }
    this.queue.push(packet)
    if (this.queue.length > MAX_QUEUED_PACKETS) {
      this.queue.shift()
    }
  }

  close(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    clearTimeout(this.warmup)
    this.queue = []
    this.socket?.close()
    if (this.process) {
      // An output such as a sound card is free again once FFmpeg has exited.
      this.process.stop()
      void this.process.exited.then(() => this.resolveClosed())
    } else if (this.talkback) {
      this.talkback.stop()
      void this.talkback.closed.then(() => this.resolveClosed())
    } else {
      this.resolveClosed()
    }
  }

  private async open(): Promise<void> {
    const { cameraName, log, videoProcessor, videoConfig, route, after } = this.options
    if (route.way === 'ffmpeg') {
      // LiveTalkback waits for it itself, and starts FFmpeg once the camera's speaker is open.
      await after
    }
    if (this.stopped) {
      return
    }
    const port = await pickPort({ type: 'udp', ip: '127.0.0.1', reserveTimeout: 15 })
    if (this.stopped) {
      return
    }
    this.port = port
    const sdp = talkbackRtpSdp(port, this.srtpKey)
    const label = `${cameraName}] [Two-way`
    if (route.way === 'ffmpeg') {
      this.process = new ReturnAudioProcess({
        label,
        videoProcessor,
        args: returnAudio(videoConfig, true, talkbackRtpInput()),
        sdp,
        log,
        debug: videoConfig.debugReturn,
        // It said why: this talker is not heard, and the next one starts another.
        onExit: () => {
          this.failed = true
        },
      })
      this.started()
    } else {
      this.talkback = new LiveTalkback({
        cameraName,
        log,
        videoProcessor,
        target: route.target,
        opus: true,
        sdp,
        input: talkbackRtpInput(),
        debug: videoConfig.debugReturn,
        after,
        onListening: () => this.started(),
      })
    }
  }

  private started(): void {
    this.warmup = setTimeout(() => {
      this.listening = true
      for (const packet of this.queue.splice(0)) {
        this.write(packet)
      }
    }, ROUTE_WARMUP_MS)
  }

  private send(packet: Buffer): void {
    const protectedPacket = this.srtp.protect(packet)
    if (!protectedPacket) {
      return
    }
    if (!this.socket) {
      this.socket = createSocket('udp4')
      this.socket.on('error', (error) => {
        this.options.log.debug(`Talking back: ${error.message}`, this.options.cameraName, this.options.videoConfig.debugReturn)
      })
      // On this machine only, as FFmpeg listens: sends wait for the bind.
      this.socket.bind(0, '127.0.0.1')
    }
    this.socket.send(protectedPacket, this.port, '127.0.0.1')
  }
}
