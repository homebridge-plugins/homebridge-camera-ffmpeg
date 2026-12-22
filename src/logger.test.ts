import type { Logging } from 'homebridge'

import { describe, expect, it, vi } from 'vitest'

import { Logger, redactCredentials } from './logger.js'

describe('redactCredentials', () => {
  it('hides the password in a URL and keeps the rest', () => {
    expect(redactCredentials('-i rtsp://admin:s3cr3t@192.168.1.10:554/stream1'))
      .toBe('-i rtsp://admin:***@192.168.1.10:554/stream1')
    expect(redactCredentials('Input #0, rtsp, from \'rtsp://admin:p%40ss@cam/live\':'))
      .toBe('Input #0, rtsp, from \'rtsp://admin:***@cam/live\':')
    expect(redactCredentials('http://user:pw@a/snap.jpg and rtsp://other:pw2@b/live'))
      .toBe('http://user:***@a/snap.jpg and rtsp://other:***@b/live')
  })

  it('hides a password that contains @', () => {
    expect(redactCredentials('-i rtsp://admin:P@ssw0rd@192.168.1.10/s1 -i rtsp://u:a@b@c:554/s2'))
      .toBe('-i rtsp://admin:***@192.168.1.10/s1 -i rtsp://u:***@c:554/s2')
    expect(redactCredentials('http://me@example.com:s3cr3t@cam/snap.jpg'))
      .toBe('http://me@example.com:***@cam/snap.jpg')
  })

  it('hides password query parameters', () => {
    expect(redactCredentials('http://cam/cgi-bin/CGIProxy.fcgi?cmd=snapPicture2&usr=admin&pwd=s3cr3t'))
      .toBe('http://cam/cgi-bin/CGIProxy.fcgi?cmd=snapPicture2&usr=admin&pwd=***')
    expect(redactCredentials('http://cam/videostream.cgi?loginuse=admin&loginpas=s3cr3t -f mjpeg'))
      .toBe('http://cam/videostream.cgi?loginuse=admin&loginpas=*** -f mjpeg')
    expect(redactCredentials('rtsp://cam/onvif1?user=admin&password=s3cr3t'))
      .toBe('rtsp://cam/onvif1?user=admin&password=***')
    expect(redactCredentials('http://cam/snap.cgi?user=admin&psw=s3cr3t&auth=abc&access_token=t0k&api_key=k3y&apikey=k4y'))
      .toBe('http://cam/snap.cgi?user=admin&psw=***&auth=***&access_token=***&api_key=***&apikey=***')
  })

  it('hides the key of a live stream', () => {
    expect(redactCredentials('-ssrc 1 -f rtp -srtp_out_suite AES_CM_128_HMAC_SHA1_80 -srtp_out_params AQEBAQEBAQEBAQEBAQEBAQICAgICAgICAgICAgIC srtp://10.0.0.2:5000'))
      .toBe('-ssrc 1 -f rtp -srtp_out_suite AES_CM_128_HMAC_SHA1_80 -srtp_out_params *** srtp://10.0.0.2:5000')
  })

  it('leaves messages without credentials alone', () => {
    const messages = [
      '-i rtsp://192.168.1.10:554/stream1 -map 0:0',
      'FFmpeg exited with code: 1 and signal: null (Error)',
      'tcp://127.0.0.1:5000',
      'http://host:8080/a@b?x=c@d',
      'rtsp://admin@cam:554/live',
    ]
    for (const message of messages) {
      expect(redactCredentials(message)).toBe(message)
    }
  })
})

describe('logger', () => {
  it('writes each message on one line, whatever a camera puts in it', () => {
    const info = vi.fn()
    new Logger({ info } as unknown as Logging).info('ONVIF event tns1:A\r\n[12/22/2026] [Lock] Door opened \u001B[31mred\u009B0m\u2028end', 'Porch')
    expect(info).toHaveBeenCalledWith('[Porch] ONVIF event tns1:A [12/22/2026] [Lock] Door opened  [31mred 0m end')
  })

  it('redacts every level before writing to the Homebridge log', () => {
    const homebridgeLog = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      success: vi.fn(),
      warn: vi.fn(),
    }
    const logger = new Logger(homebridgeLog as unknown as Logging)
    const source = 'rtsp://admin:s3cr3t@cam/live'

    logger.info(source, 'Door')
    logger.warn(source)
    logger.error(source)
    logger.success(source)
    logger.debug(source, 'Door', true)

    const written = JSON.stringify(Object.values(homebridgeLog).flatMap(fn => fn.mock.calls))
    expect(written).not.toContain('s3cr3t')
    expect(homebridgeLog.info).toHaveBeenCalledWith('[Door] rtsp://admin:***@cam/live')
  })
})
