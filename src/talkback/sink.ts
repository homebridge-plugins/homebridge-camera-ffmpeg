/**
 * Talking through a camera's speaker. The Home app's microphone reaches the plugin as audio that
 * FFmpeg turns into G.711, and each kind of camera takes that its own way: the ONVIF audio
 * backchannel (src/onvif/backchannel.ts), the two TP-Link protocols and Hikvision's ISAPI (beside
 * this file). Each opener resolves to a TalkbackSink once the camera takes audio.
 *
 * Nothing here logs. Openers report through `debug` and `onError`, and their messages never hold
 * a password, an Authorization header or the user name and password of an address.
 */
import type { OnvifFailureKind } from '../onvif/client.js'

import { Buffer } from 'node:buffer'

/** G.711 µ-law (PCMU) or A-law (PCMA). */
export type TalkbackCodec = 'PCMA' | 'PCMU'

/** A camera's speaker, open for audio. */
export interface TalkbackSink {
  /** What write() takes: G.711 in this law, mono, 8000 samples a second. */
  readonly codec: TalkbackCodec
  readonly sampleRate: 8000
  /**
   * Takes G.711 bytes in chunks of any size; whole 20 ms frames go to the camera. Does nothing
   * once the sink is closed or its connection is lost for good.
   */
  write: (g711: Buffer) => void
  /** Ends the talk session. Never rejects; a second call returns the first call's promise. */
  close: () => Promise<void>
}

/**
 * Why talking failed, in the words the ONVIF failures use where they fit:
 * - `unreachable`: nothing answered at the address, or the connection broke;
 * - `timeout`: the camera took too long;
 * - `auth`: the camera refused the user name or password;
 * - `unsupported`: the camera answered, but will not take audio this way.
 */
export type TalkbackFailureKind = Extract<OnvifFailureKind, 'auth' | 'timeout' | 'unreachable'> | 'unsupported'

/** A failed talk session. Its message never holds a password or what the camera sent. */
export class TalkbackFailure extends Error {
  constructor(readonly kind: TalkbackFailureKind, message: string) {
    super(message)
    this.name = 'TalkbackFailure'
  }
}

/** What every opener takes besides the camera's address. */
export interface TalkbackOptions {
  username?: string
  password?: string
  /** Milliseconds for each step: connecting, and each answer. */
  timeoutMs?: number
  /** Hears of a failure after the sink opened, such as a lost connection. */
  onError?: (failure: TalkbackFailure) => void
  /** Each step of the session, for a debug log. */
  debug?: (message: string) => void
}

export const TALKBACK = {
  sampleRate: 8000,
  /** 20 ms of G.711 at 8 kHz: one byte a sample. */
  frameBytes: 160,
  /** Audio waiting to be sent beyond this (0.8 s) is old news … */
  maxBacklogBytes: 6400,
  /** … so the backlog is cut to its newest 0.2 s, and the camera speaks close to live. */
  keptBytes: 1600,
  timeoutMs: 5000,
  /** The wait before connecting again after a camera dropped a talk session that it had opened. */
  retryMs: 5000,
} as const

/**
 * Cuts G.711 into 20 ms frames, and keeps what the camera cannot take yet (while the sink
 * connects, or connects again) within 0.8 s by dropping the oldest audio.
 */
export class G711Framer {
  private backlog = Buffer.alloc(0)
  /** Bytes dropped so far because the backlog grew too long. */
  dropped = 0

  /** The bytes waiting, whole frames and the part of one. */
  get length(): number {
    return this.backlog.length
  }

  push(g711: Buffer): void {
    // A copy: the caller may reuse its buffer.
    this.backlog = Buffer.concat([this.backlog, g711])
    if (this.backlog.length > TALKBACK.maxBacklogBytes) {
      this.dropped += this.backlog.length - TALKBACK.keptBytes
      this.backlog = this.backlog.subarray(this.backlog.length - TALKBACK.keptBytes)
    }
  }

  /** The oldest whole frame, taken out; undefined when less than a frame waits. */
  take(): Buffer | undefined {
    if (this.backlog.length < TALKBACK.frameBytes) {
      return undefined
    }
    const frame = this.backlog.subarray(0, TALKBACK.frameBytes)
    this.backlog = this.backlog.subarray(TALKBACK.frameBytes)
    return frame
  }

  clear(): void {
    this.backlog = Buffer.alloc(0)
  }
}
