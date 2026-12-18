/**
 * Play Test Tone: FFmpeg makes a 2-second beep and sends it out through the draft's speaker output,
 * the same returnAudioTarget that carries the Home app's voice. It tests the way out to the camera;
 * the way in from HomeKit is fixed code. One tone at a time, and none outlives the server.
 */
import type { TestToneAnswer } from '../protocol.js'

import { TEST_TONE_SECONDS, testTone } from '../../ffmpeg/args.js'
import { FfmpegRun } from '../../ffmpegRunner.js'
import { redactCredentials } from '../../logger.js'

/** A line FFmpeg writes with `-loglevel level` about an error. */
const ERROR_LINE = /\[(?:error|fatal)\]/

/** Longer is not speaker output anyone types. */
const MAX_TARGET = 2000

/** How long FFmpeg gets beyond the tone itself, to start and to reach the camera. */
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

export class TestToneService {
  private playing?: FfmpegRun

  constructor(private readonly options: TestToneOptions) {}

  async play(body: unknown): Promise<TestToneAnswer> {
    const given = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).returnAudioTarget : undefined
    const target = typeof given === 'string' && given.length <= MAX_TARGET ? given.trim() : ''
    if (target === '') {
      return { ok: false, kind: 'no-target' }
    }
    if (this.playing?.running) {
      return { ok: false, kind: 'busy' }
    }
    let firstError: string | undefined
    let lastLine: string | undefined
    const run = new FfmpegRun({
      path: await this.options.ffmpegPath(),
      args: testTone({ source: '', returnAudioTarget: target }),
      stdout: false,
      onStderrLine: (line) => {
        // The first error and the last line are what count.
        if (firstError === undefined && ERROR_LINE.test(line)) {
          firstError = line
        }
        lastLine = line
      },
    })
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
    this.playing?.kill()
  }
}
