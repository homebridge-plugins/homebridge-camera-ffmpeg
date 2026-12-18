import type { FailureKind } from '../protocol.js'

import { describe, expect, it } from 'vitest'

import { failureText } from './strings.js'

const KINDS: Array<FailureKind> = ['ffmpeg-missing', 'auth', 'unreachable', 'not-found', 'busy', 'encoder', 'h265', 'not-h264', 'no-sound', 'unreadable', 'no-picture', 'slow-browser', 'no-player', 'undecodable', 'unknown']

describe('why a preview failed', () => {
  it('has its own sentence and something to do for every kind but the unknown', () => {
    const titles = new Set<string>()
    for (const kind of KINDS) {
      const { title, hint } = failureText({ kind }, 'homekit')
      titles.add(title)
      if (kind !== 'unknown') {
        expect(hint, kind).toBeTruthy()
      }
    }
    expect(titles.size).toBe(KINDS.length)
    expect(failureText({ kind: 'unknown' }, 'homekit')).toEqual({ title: 'The preview failed.' })
  })

  it('sends a browser that cannot keep up to the hardware decoder, unless that is the one', () => {
    expect(failureText({ kind: 'slow-browser' }, 'homekit', 'browser').hint).toContain('HTTPS')
    expect(failureText({ kind: 'slow-browser' }, 'homekit', 'hardware').hint).toBe('Choose a smaller picture under Simulate.')
  })

  it('names what it can', () => {
    expect(failureText({ kind: 'unreachable', host: '192.168.1.22:554' }, 'camera').title).toBe('Could not reach the camera at 192.168.1.22:554.')
    expect(failureText({ kind: 'encoder', encoder: 'h264_vaapi' }, 'homekit').title).toBe('This FFmpeg does not have the encoder "h264_vaapi".')
    expect(failureText({ kind: 'ffmpeg-missing', path: '/usr/local/bin/ffmpeg' }, 'homekit').title).toBe('FFmpeg was not found at /usr/local/bin/ffmpeg.')
    expect(failureText({ kind: 'not-h264', codec: 'mjpeg' }, 'camera').title).toBe('The camera sends MJPEG. This preview shows H.264 only.')
  })

  it('points an H.265 camera to the mode that converts it, or to an encoder', () => {
    expect(failureText({ kind: 'h265' }, 'camera')).toEqual({
      title: 'The camera sends H.265. This preview shows H.264 only.',
      hint: 'Choose What HomeKit gets to see the video as HomeKit gets it.',
    })
    expect(failureText({ kind: 'h265' }, 'homekit').hint).toBe('Let FFmpeg convert the video: choose an encoder instead of copy.')
  })
})
