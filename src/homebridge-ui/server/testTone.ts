/**
 * Play Test Tone: FFmpeg sends a recorded voice out through the draft's speaker output, the same
 * returnAudioTarget that carries the Home app's voice, or, for a camera the plugin talks to itself,
 * to the camera's speaker, opened as a live view opens it. It tests the way out to the camera; the
 * way in from HomeKit is fixed code. One tone at a time, and none outlives the server.
 */
import type { Buffer } from 'node:buffer'

import type { TalkbackTarget, TalkbackType } from '../../config/talkback.js'
import type { TalkbackSink } from '../../talkback/sink.js'
import type { TestToneAnswer } from '../protocol.js'

import { fileURLToPath } from 'node:url'

import { talkbackRoute } from '../../config/talkback.js'
import { TEST_TONE_SECONDS, testTone, testToneG711 } from '../../ffmpeg/args.js'
import { FfmpegRun } from '../../ffmpegRunner.js'
import { redactCredentials } from '../../logger.js'
import { openTalkback } from '../../talkback/open.js'
import { TalkbackFailure } from '../../talkback/sink.js'
import { hostPort } from '../../talkback/socket.js'

/**
 * What the voice says, one after the other: "Mic check, 1, 2, 3." and "Testing, testing, 1, 2, 3."
 * Two, so that a second press is heard as its own. The build copies the recordings with the page's
 * other files.
 */
export const RECORDINGS = ['mic-check.wav', 'testing.wav'].map(name => fileURLToPath(new URL(`../public/sounds/${name}`, import.meta.url)))

/** A line FFmpeg writes with `-loglevel level` about an error. */
const ERROR_LINE = /\[(?:error|fatal)\]/

/** Longer is not speaker output, or an address, anyone types. */
const MAX_TARGET = 2000

/** How long FFmpeg gets beyond the recording itself, to start and to reach the camera. */
export const TEST_TONE_SLACK_MS = 8000

export interface TestToneOptions {
  ffmpegPath: () => Promise<string>
  /** For the tests: how long the tone may take in all. */
  timeoutMs?: number
}

/**
 * The line that says why FFmpeg failed: its first error, as later ones follow from it (a refused
 * connection comes before "Nothing was written into output file"), else its last line.
 */
export function ffmpegReason(lines: ReadonlyArray<string>): string | undefined {
  const error = lines.find(line => ERROR_LINE.test(line))
  const line = error ?? lines.at(-1)
  return line === undefined ? undefined : redactCredentials(line.replace(/^(?:\[[^\]]+\]\s*)+/, '').trim()).slice(0, 300)
}

/** A string from the page, or nothing when it is not one or is longer than anyone types. */
function given(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_TARGET ? value : undefined
}

/** The draft as a camera, for talkbackRoute(): what the page sent, and nothing else. */
function draftCamera(body: Record<string, unknown>): Parameters<typeof talkbackRoute>[0] {
  const onvif = typeof body.onvif === 'object' && body.onvif !== null ? body.onvif as Record<string, unknown> : {}
  return {
    name: '',
    videoConfig: {
      source: given(body.source) ?? '',
      returnAudioTarget: given(body.returnAudioTarget)?.trim(),
      talkback: body.talkback as never,
    },
    onvif: { address: given(onvif.address), username: given(onvif.username), password: given(onvif.password) },
  }
}

export class TestToneService {
  private busy = false
  /** How many times the voice went out: the next recording follows from it. */
  private played = 0
  private playing?: FfmpegRun
  private speaker?: TalkbackSink
  private closed = false

  constructor(private readonly options: TestToneOptions) {}

  async play(body: unknown): Promise<TestToneAnswer> {
    const route = talkbackRoute(draftCamera(typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}))
    if (route.way === 'unusable' && (route.problem === 'no-host' || route.problem === 'not-rtsp')) {
      return { ok: false, kind: 'no-speaker', message: route.problem, speaker: route.type as TalkbackType }
    }
    if (route.way !== 'ffmpeg' && route.way !== 'built-in') {
      return { ok: false, kind: 'no-target' }
    }
    // Taken before anything is awaited, so that two quick presses play one tone.
    if (this.busy) {
      return { ok: false, kind: 'busy' }
    }
    this.busy = true
    const recording = RECORDINGS[this.played % RECORDINGS.length]!
    try {
      const answer = route.way === 'ffmpeg'
        ? await this.throughFfmpeg(testTone({ source: '', returnAudioTarget: route.options }, recording))
        : await this.throughSpeaker(route.target, recording)
      // One that did not go out was not heard: the next press says it again.
      if (answer.ok) {
        this.played++
      }
      return answer
    } finally {
      this.busy = false
    }
  }

  /** The recording through the camera's speaker, which is let go however it ends. */
  private async throughSpeaker(target: TalkbackTarget, recording: string): Promise<TestToneAnswer> {
    const speaker = target.type
    const at = hostPort(target.host, target.port)
    let lost: TalkbackFailure | undefined
    let sink: TalkbackSink
    try {
      sink = await openTalkback(target, {
        timeoutMs: this.options.timeoutMs,
        // Once the tone has started, any trouble ends it: a test does not connect again.
        onError: (failure) => {
          lost ??= failure
          this.playing?.stop(1000)
        },
      })
    } catch (error) {
      const failure = error instanceof TalkbackFailure ? error : new TalkbackFailure('unreachable', 'Connecting failed.')
      return failure.kind === 'auth' || failure.kind === 'unsupported'
        ? { ok: false, kind: failure.kind, speaker }
        : { ok: false, kind: failure.kind, message: at, speaker }
    }
    this.speaker = sink
    try {
      if (this.closed) {
        return { ok: false, kind: 'timeout', message: at, speaker }
      }
      const answer = await this.throughFfmpeg(testToneG711(sink.codec, recording), chunk => sink.write(chunk))
      if (lost) {
        return lost.kind === 'auth' || lost.kind === 'unsupported'
          ? { ok: false, kind: lost.kind, speaker }
          : { ok: false, kind: lost.kind, message: at, speaker }
      }
      return answer.ok || answer.kind !== 'timeout' ? answer : { ...answer, message: at, speaker }
    } finally {
      this.speaker = undefined
      await sink.close()
    }
  }

  /** FFmpeg plays the recording and sends it out, or writes it to `onStdout`. */
  private async throughFfmpeg(args: Array<string>, onStdout?: (chunk: Buffer) => void): Promise<TestToneAnswer> {
    let firstError: string | undefined
    let lastLine: string | undefined
    const run = new FfmpegRun({
      path: await this.options.ffmpegPath(),
      args,
      stdout: onStdout !== undefined,
      onStderrLine: (line) => {
        // The first error and the last line are what count.
        if (firstError === undefined && ERROR_LINE.test(line)) {
          firstError = line
        }
        lastLine = line
      },
    })
    if (onStdout) {
      run.process.stdout?.on('data', onStdout)
    }
    this.playing = run
    let late = false
    const timer = setTimeout(() => {
      late = true
      run.stop(1000)
    }, this.options.timeoutMs ?? TEST_TONE_SECONDS * 1000 + TEST_TONE_SLACK_MS)
    const exit = await run.exited
    clearTimeout(timer)
    if (this.playing === run) {
      this.playing = undefined
    }
    if (exit.error) {
      return { ok: false, kind: 'no-ffmpeg', message: redactCredentials(exit.error.message) }
    }
    if (late) {
      return { ok: false, kind: 'timeout' }
    }
    if (exit.code === 0) {
      return { ok: true }
    }
    const message = ffmpegReason([firstError, lastLine].filter(line => line !== undefined))
    return message ? { ok: false, kind: 'failed', message } : { ok: false, kind: 'failed' }
  }

  close(): void {
    this.closed = true
    this.playing?.kill()
    void this.speaker?.close()
  }
}
