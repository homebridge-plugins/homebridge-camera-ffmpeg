import type { PreviewFailure } from '../protocol.js'
import type { FailureContext } from './failures.js'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { redactCredentials } from '../../logger.js'
import { classifyFailure, sourceHost } from './failures.js'

// What FFmpeg 8.0 wrote, with -loglevel level+info, for each way a preview fails: against a
// stand-in camera that answers RTSP and HTTP with the status asked for, a closed port, an address
// nobody answers, a name that does not resolve, and real files.
function output(name: string): Array<string> {
  // As the session keeps it: line by line, passwords hidden.
  return readFileSync(new URL(`./fixtures/failures/${name}.txt`, import.meta.url), 'utf8').split('\n').filter(line => line !== '').map(redactCredentials)
}

const context: FailureContext = { source: '-rtsp_transport tcp -i rtsp://admin:secret@192.168.1.20/live', ffmpegPath: '/usr/bin/ffmpeg', mode: 'homekit', audio: false }

function classify(name: string, more: Partial<FailureContext> = {}, failure: Partial<PreviewFailure> = {}) {
  return classifyFailure({ exit: { code: 8, signal: null }, output: output(name), ...failure }, { ...context, ...more })
}

describe('a failed preview', () => {
  it('names a password the camera refused', () => {
    expect(classify('rtsp-401')).toEqual({ kind: 'auth', line: 'Error opening input files: Server returned 401 Unauthorized (authorization failed)' })
    expect(classify('http-401').kind).toBe('auth')
  })

  it('names a camera it could not reach, by its address and no password', () => {
    expect(classify('rtsp-refused')).toEqual({ kind: 'unreachable', host: '192.168.1.20:554', line: 'Error opening input files: Connection refused' })
    expect(classify('rtsp-timeout').kind).toBe('unreachable')
    expect(classify('rtsp-dns')).toMatchObject({ kind: 'unreachable', line: 'Failed to resolve hostname camera.invalid: nodename nor servname provided, or not known' })
  })

  it('names a path the camera does not have', () => {
    expect(classify('rtsp-404').kind).toBe('not-found')
    expect(classify('http-404').kind).toBe('not-found')
  })

  it('names a camera that takes no more connections', () => {
    expect(classify('rtsp-453')).toEqual({ kind: 'busy', line: 'method DESCRIBE failed: 453 Not Enough Bandwidth' })
    expect(classify('rtsp-503').kind).toBe('busy')
  })

  it('names the encoder this FFmpeg lacks', () => {
    expect(classify('unknown-encoder')).toEqual({ kind: 'encoder', encoder: 'h264_vaapi', line: 'Unknown encoder \'h264_vaapi\'' })
  })

  it('names H.265, and other video that is not H.264', () => {
    expect(classify('hevc', { mode: 'camera' })).toMatchObject({ kind: 'h265' })
    expect(classify('invalid-data')).toMatchObject({ kind: 'not-h264', codec: 'bintext' })
  })

  it('names a stream without sound when the camera\'s audio is on', () => {
    expect(classify('no-audio', { audio: true })).toEqual({ kind: 'no-sound', line: 'Output file does not contain any stream' })
  })

  it('names a stream it could not understand', () => {
    expect(classify('codec-parameters').kind).toBe('unreadable')
    expect(classify('codec-parameters-rtp').kind).toBe('unreadable')
  })

  it('names an FFmpeg that is not there', () => {
    expect(classifyFailure({ exit: { code: -2, signal: null, error: 'spawn /opt/ffmpeg ENOENT' }, output: [] }, { ...context, ffmpegPath: '/opt/ffmpeg' }))
      .toEqual({ kind: 'ffmpeg-missing', path: '/opt/ffmpeg', line: 'spawn /opt/ffmpeg ENOENT' })
  })

  it('tells a camera that sent no picture from one it never answered', () => {
    expect(classifyFailure({ noPicture: { connected: true, seconds: 30 }, output: ['[info] Input #0, rtsp, from \'rtsp://admin:***@192.168.1.20/live\':'] }, context))
      .toEqual({ kind: 'no-picture', line: 'Input #0, rtsp, from \'rtsp://admin:***@192.168.1.20/live\':' })
    expect(classifyFailure({ noPicture: { connected: false, seconds: 30 }, output: [] }, context)).toEqual({ kind: 'unreachable', host: '192.168.1.20:554' })
  })

  it('shows FFmpeg\'s last error line when it knows no better, passwords hidden', () => {
    expect(classifyFailure({ exit: { code: 1, signal: null }, output: ['[info] fine', '[error] something odd at rtsp://admin:secret@camera/live', '[info] Conversion failed!'] }, context))
      .toEqual({ kind: 'unknown', line: 'something odd at rtsp://admin:***@camera/live' })
  })
})

describe('the camera\'s address', () => {
  it('comes from the source\'s URL, with the protocol\'s port when it names none', () => {
    expect(sourceHost('-rtsp_transport tcp -i rtsp://admin:p@ss@192.168.1.20/live')).toBe('192.168.1.20:554')
    expect(sourceHost('-i http://camera.local:8080/video.mjpg')).toBe('camera.local:8080')
    expect(sourceHost('-f v4l2 -i /dev/video0')).toBeUndefined()
  })
})
