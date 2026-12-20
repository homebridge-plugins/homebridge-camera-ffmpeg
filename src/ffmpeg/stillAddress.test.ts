import { describe, expect, it, vi } from 'vitest'

import { ffmpegFormAddress, stillAddress } from './stillAddress.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('ffmpeg/stillAddress.ts loaded homebridge')
})

const URL = 'http://admin:S3ntinel@192.0.2.5/cgi-bin/snapshot.cgi?channel=1'

describe('the camera\'s own snapshot address in stillImageSource', () => {
  it('is a plain address, as it is', () => {
    expect(stillAddress(URL)).toEqual({ address: URL, form: 'plain' })
    expect(stillAddress(' https://192.0.2.5/snap.jpg ')).toEqual({ address: 'https://192.0.2.5/snap.jpg', form: 'plain' })
  })

  it.each([
    `-i ${URL}`,
    '-i https://192.0.2.5/snap.jpg',
    `-f mjpeg -i ${URL}`,
    `-f image2 -i ${URL}`,
    `-analyzeduration 0 -probesize 32 -i ${URL}`,
    `-probesize 5M -i ${URL}`,
    `-i ${URL} -vframes 1 -r 1`,
    `-f mjpeg -i ${URL} -vframes 1 -r 1`,
    `-i ${URL} -frames:v 1`,
    `-i ${URL} -r 30/1`,
    `-re -i ${URL}`,
    `  -i   ${URL}  `,
  ])('is FFmpeg\'s form that only reads one picture: %s', (still) => {
    expect(stillAddress(still)).toEqual({ address: still.includes('https://192.0.2.5') ? 'https://192.0.2.5/snap.jpg' : URL, form: 'ffmpeg' })
  })

  it.each([
    `-rtsp_transport tcp -i ${URL}`,
    `-user_agent Mozilla -i ${URL}`,
    `-i ${URL} -ss 1`,
    `-f mpjpeg -i ${URL}`,
    `-f mjpeg`,
    `-i ${URL} -vframes 2`,
    `-i ${URL} -r fast`,
    `-analyzeduration -i ${URL}`,
    `-i ${URL} -i ${URL}`,
    `-i ${URL} -i rtsp://192.0.2.5/stream`,
    '-i rtsp://192.0.2.5/stream',
    '-i /dev/video0',
    '-i HTTP://192.0.2.5/snap.jpg',
    '-i',
    `${URL} -i ${URL}`,
    `-i "${URL}"`,
    'still',
  ])('is nothing else, which FFmpeg reads as before: %s', (still) => {
    expect(ffmpegFormAddress(still)).toBeUndefined()
    expect(stillAddress(still)).toBeUndefined()
  })

  it('is nothing when there is none', () => {
    for (const still of [undefined, '', '  ', 42]) {
      expect(stillAddress(still)).toBeUndefined()
    }
  })
})
