import type { Logger } from './logger.js'
import type { StreamingDelegate } from './streamingDelegate.js'

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FfmpegProcess, MAX_ERROR_LINES } from './ffmpeg.js'

interface FakeProcess extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
  killed: boolean
  exitCode: number | null
  signalCode: string | null
}
let fake: FakeProcess

vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => {
    fake = new EventEmitter() as FakeProcess
    fake.stdin = new PassThrough()
    fake.stdout = new PassThrough()
    fake.stderr = new PassThrough()
    fake.killed = false
    fake.exitCode = null
    fake.signalCode = null
    fake.kill = vi.fn(() => {
      fake.killed = true
      return true
    })
    return fake
  }),
}))

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger

describe('ffmpegProcess', () => {
  let delegate: StreamingDelegate

  beforeEach(() => {
    vi.clearAllMocks()
    delegate = {
      stopStream: vi.fn(),
      controller: { forceStopStreamingSession: vi.fn() },
    } as unknown as StreamingDelegate
  })

  function exit(code: number | null, signal: string | null): void {
    fake.exitCode = code
    fake.signalCode = signal
    fake.emit('exit', code, signal)
    fake.emit('close', code, signal)
  }

  it('ends the HomeKit stream when FFmpeg is killed by someone else', () => {
    const callback = vi.fn()
    new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate, callback)
    fake.stderr.write('first line\n')

    exit(null, 'SIGKILL')

    expect(delegate.stopStream).toHaveBeenCalledWith('session-1')
    expect(delegate.controller.forceStopStreamingSession).toHaveBeenCalledWith('session-1')
  })

  it('reports the failure to HomeKit when FFmpeg exits before the stream starts', () => {
    const callback = vi.fn()
    new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate, callback)

    exit(255, null)

    expect(callback).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledWith(expect.any(Error))
    expect(delegate.stopStream).toHaveBeenCalledWith('session-1')
  })

  it('treats any exit after stop() as expected', () => {
    const process = new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate)

    process.stop()
    exit(255, null)

    expect(delegate.stopStream).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('shows the first FFmpeg errors without debug when FFmpeg stops on its own, and says why', async () => {
    new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate, vi.fn())
    fake.stderr.write('[info] Input #0, rtsp\n')
    for (let i = 1; i <= MAX_ERROR_LINES + 3; i++) {
      fake.stderr.write(`[h264 @ 0x1] [error] error while decoding MB ${i}\n`)
    }
    fake.stderr.write('[in#0 @ 0x2] [error] Error opening input: Server returned 401 Unauthorized\n')
    await new Promise(resolve => setImmediate(resolve))
    // Held while the stream runs.
    expect(log.error).not.toHaveBeenCalled()
    exit(8, null)

    const errors = vi.mocked(log.error).mock.calls.map(([message]) => message)
    expect(errors.slice(0, MAX_ERROR_LINES)).toEqual(Array.from({ length: MAX_ERROR_LINES }, (_, i) => `[h264 @ 0x1] [error] error while decoding MB ${i + 1}`))
    expect(errors[MAX_ERROR_LINES]).toBe('FFmpeg reported 4 more errors. Turn on debug for this camera to see them all.')
    expect(errors.at(-1)).toBe('FFmpeg exited with code: 8 and signal: null (Error). FFmpeg said: Error opening input: Server returned 401 Unauthorized')
    expect(errors).toHaveLength(MAX_ERROR_LINES + 2)
    expect(log.debug).not.toHaveBeenCalledWith('[info] Input #0, rtsp', 'Camera', true)
  })

  it('keeps the errors of a stream that works, such as before the first keyframe, out of the log', async () => {
    const process = new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate, vi.fn())
    fake.stderr.write('[h264 @ 0x1] [error] non-existing PPS 0 referenced\n')
    await new Promise(resolve => setImmediate(resolve))
    process.stop()
    exit(255, null)

    expect(log.error).not.toHaveBeenCalled()
  })

  it('survives writing to an FFmpeg that is already gone', () => {
    const process = new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate)

    fake.stdin.end()
    expect(() => process.stop()).not.toThrow()
    fake.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
  })
})
