import type { Logger } from './logger.js'
import type { Mp4Session } from './settings.js'

import { execPath } from 'node:process'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { PreBuffer } from './prebuffer.js'

const log = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
} as unknown as Logger

describe('preBuffer', () => {
  const sessions: Array<Mp4Session> = []

  afterEach(() => {
    for (const session of sessions.splice(0)) {
      session.process.kill()
      session.server.close()
    }
  })

  it('starts one session per camera and reuses it for that camera', async () => {
    // Node stands in for FFmpeg: it rejects the FFmpeg arguments and exits.
    const first = new PreBuffer(log, '-i rtsp://camera-1', 'Camera 1', execPath)
    const second = new PreBuffer(log, '-i rtsp://camera-2', 'Camera 2', execPath)

    const firstSession = await first.startPreBuffer()
    sessions.push(firstSession)
    const secondSession = await second.startPreBuffer()
    sessions.push(secondSession)

    expect(secondSession).not.toBe(firstSession)
    expect(secondSession.server).not.toBe(firstSession.server)
    expect(await first.startPreBuffer()).toBe(firstSession)
  })

  it('does not log the camera source, which can hold credentials', async () => {
    vi.clearAllMocks()
    const preBuffer = new PreBuffer(log, '-i rtsp://alice:secret-password@camera/private', 'Camera', execPath)
    sessions.push(await preBuffer.startPreBuffer())

    const logged = JSON.stringify(Object.values(log).flatMap(fn => vi.mocked(fn).mock.calls))
    expect(logged).not.toContain('secret-password')
    expect(logged).not.toContain('rtsp://')
  })
})
