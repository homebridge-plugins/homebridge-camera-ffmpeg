import type { Logger } from './logger.js'
import type { StreamingDelegate } from './streamingDelegate.js'

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FfmpegProcess } from './ffmpeg.js'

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

  it('survives writing to an FFmpeg that is already gone', () => {
    const process = new FfmpegProcess('Camera', 'session-1', 'ffmpeg', ['-i', 'rtsp://camera'], log, false, delegate)

    fake.stdin.end()
    expect(() => process.stop()).not.toThrow()
    fake.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
  })
})
