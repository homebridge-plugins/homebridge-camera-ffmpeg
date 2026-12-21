import { describe, expect, it } from 'vitest'

import { controlCameras } from '../../../config/controls.test.helper.js'
import { cameraList } from '../../../config/patch.js'
import { buildCatalog, leaksIn, privateLiterals } from '../catalog/build.js'
import { catalogInputs } from '../catalog/catalog.test.helper.js'
import { privateIn, privateValuesOf, shareCamera } from './sharePage.js'

const INPUT = { title: 'Acme X1', date: '2026-12-18' }

describe('sharing a working configuration', () => {
  it('writes every camera with words in place of what names the person, and reads back into the catalogue with nothing skipped', () => {
    const { names, pages, notPrivate } = catalogInputs()
    const tally = { shared: 0, refused: {} as Record<string, number> }
    for (const { label, draft, index } of controlCameras()) {
      const camera = cameraList(draft)[index]
      const shared = shareCamera(camera, INPUT)
      if ('refused' in shared) {
        tally.refused[shared.refused.code] = (tally.refused[shared.refused.code] ?? 0) + 1
        continue
      }
      tally.shared++
      const { text } = shared
      expect(privateIn(text, privateValuesOf(camera)), label).toEqual([])
      // And by what the catalogue's builder finds in the whole shared page, which Share does not use.
      const page = pages.find(entry => label.startsWith(`${entry.file} `))
      if (page) {
        const literals = privateLiterals([page])
        notPrivate?.forEach(value => literals.delete(value))
        expect(leaksIn(text, literals).length, label).toBe(0)
      }
      expect(/"(?:serialNumber|onvif|mqtt|manufacturer|model|template)":/.test(text), label).toBe(false)
      // What Share writes is a page the catalogue takes as it is: nothing skipped, nothing private.
      const { report } = buildCatalog({ pages: [{ file: 'Acme-X1.md', text }], names })
      expect(report.skipped.map(skip => skip.reason), label).toEqual([])
    }
    // The rest are shared pages with words where a real configuration has numbers, such as a port
    // written PORT, or with a separate input for sound.
    expect(tally.shared).toBeGreaterThanOrEqual(140)
    expect(Object.keys(tally.refused).sort()).toEqual(['addressInPath', 'localFile', 'portNotNumber', 'secret', 'unreadable'])
  })

  it('writes the page as docs/_configs has them', () => {
    const shared = shareCamera({
      name: 'Backyard',
      manufacturer: 'Reolink',
      model: 'RLC-410W',
      serialNumber: '00112233',
      motion: true,
      template: 'reolink/rlc-410w',
      videoConfig: {
        source: '-rtsp_transport tcp -re -i rtsp://admin:pa$$word@192.168.1.30:554/h264Preview_01_main',
        stillImageSource: '-i http://192.168.1.30/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=wuuPhkmUCeI9WG7C&user=admin&password=pa$$word',
        audio: true,
        debug: true,
      },
      onvif: { address: 'http://192.168.1.30:8000/onvif/device_service', username: 'admin', password: 'pa$$word', events: true },
    }, { ...INPUT, title: 'Reolink RLC-410W', comment: 'Homebridge on a Raspberry Pi 4', notes: 'Smooth with copy.' })
    expect(shared).toEqual({
      left: [],
      text: [
        '---',
        'title: Reolink RLC-410W',
        'comment: Homebridge on a Raspberry Pi 4',
        'date: 2026-12-18',
        '---',
        'Smooth with copy.',
        '',
        '```json',
        '{',
        '  "platform": "Camera-ffmpeg",',
        '  "cameras": [',
        '    {',
        '      "name": "Reolink RLC-410W",',
        '      "motion": true,',
        '      "videoConfig": {',
        '        "source": "-rtsp_transport tcp -re -i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/h264Preview_01_main",',
        '        "stillImageSource": "-i http://CAMERA-IP/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=snapshot&user=USERNAME&password=PASSWORD",',
        '        "audio": true',
        '      }',
        '    }',
        '  ]',
        '}',
        '```',
        '',
      ].join('\n'),
    })
  })

  it('puts a word in place of a stream id, and leaves out what it cannot read part by part', () => {
    const shared = shareCamera({
      videoConfig: {
        source: '-i rtsps://192.168.1.1:7441/AbCdEf1234567890xyZ?enableSrtp',
        subSource: '-i rtsp://192.168.1.1/live -i rtsp://192.168.1.1/sound',
        stillImageSource: 'http://192.168.1.1/snap.jpg?token=abc',
        returnAudioTarget: '-f rtp rtp://192.168.1.1:5000',
        videoFilter: 'drawtext=text=192.168.1.1',
        maxWidth: 1280,
      },
      otherPlugin: { key: 'value' },
    }, INPUT)
    expect('text' in shared && shared.text).toContain('"source": "-i rtsps://CAMERA-IP:7441/STREAM-ID?enableSrtp"')
    expect('text' in shared && shared.text).toContain('"maxWidth": 1280')
    expect(shared.left).toEqual([
      { key: 'otherPlugin', reason: { code: 'notShared' } },
      { key: 'videoConfig.subSource', reason: { code: 'unreadable' } },
      { key: 'videoConfig.stillImageSource', reason: { code: 'secret', key: 'token' } },
      { key: 'videoConfig.videoFilter', reason: { code: 'private' } },
      { key: 'videoConfig.returnAudioTarget', reason: { code: 'private' } },
    ])
  })

  it('puts a word in place of an id with a suffix, and leaves out any key that may hold a token', () => {
    const text = (source: string): string | undefined => {
      const shared = shareCamera({ videoConfig: { source } }, INPUT)
      return 'text' in shared ? shared.text : undefined
    }
    expect(text('-i rtsps://192.168.1.1:7441/5a1b2c3d4e5f6a7b8c9d0e1f_0?enableSrtp')).toContain('rtsps://CAMERA-IP:7441/STREAM-ID?enableSrtp')
    expect(text('-i rtsp://cam.local/user=alice_password=s3cret_channel=1_stream=0.sdp')).toContain('rtsp://CAMERA-IP/user=USERNAME_password=PASSWORD_channel=1_stream=0.sdp')
    for (const query of ['apiToken=abc123', 'authKey=abc123', 'x-session-id=42', 'hash=9f', 'authbasic=YWxpY2U6czNjcmV0MQ==']) {
      expect(shareCamera({ videoConfig: { source: `-i rtsp://cam.local/live?${query}` } }, INPUT), query).toMatchObject({ refused: { code: 'secret' } })
    }
    expect(shareCamera({ videoConfig: { source: '-headers "Authorization: Basic YWxpY2U=" -i http://cam.local/video' } }, INPUT)).toMatchObject({ refused: { code: 'unreadable' } })
  })

  it('writes nothing for a camera whose stream address it cannot read part by part', () => {
    expect(shareCamera({ videoConfig: { source: '-i /home/pi/clip.mp4' } }, INPUT)).toEqual({ refused: { code: 'localFile' }, left: [] })
    expect(shareCamera({ videoConfig: { source: '-i http://cam/video?key=k3y' } }, INPUT)).toEqual({ refused: { code: 'secret', key: 'key' }, left: [] })
    expect(shareCamera({ videoConfig: {} }, INPUT)).toEqual({ refused: { code: 'unreadable' }, left: [] })
  })

  it('keeps the title and notes from breaking the page', () => {
    const shared = shareCamera({ videoConfig: { source: '-i rtsp://cam.local/live' } }, { ...INPUT, title: ' Acme\nX1: v2 ', notes: '```\nbad\n```' })
    expect('text' in shared && shared.text.split('\n').slice(0, 7)).toEqual(['---', 'title: "Acme X1: v2"', 'date: 2026-12-18', '---', '\'\'\'\nbad\n\'\'\''.split('\n')[0], 'bad', '\'\'\''])
  })

  it('leaves out how the camera talks back, and the host and sign-in it talks back with', () => {
    const camera = {
      videoConfig: {
        source: '-rtsp_transport tcp -i rtsp://relay:relay-pass@192.0.2.5:8554/porch',
        talkback: { type: 'hikvision', host: 'porch-cam.example', username: 'talker', password: 'S3ntinel-talk', channel: 2 },
      },
    }
    const shared = shareCamera(camera, INPUT)
    expect(shared.left).toEqual([{ key: 'videoConfig.talkback', reason: { code: 'private' } }])
    expect('text' in shared && shared.text).not.toMatch(/talkback|hikvision|porch-cam|talker|S3ntinel/)
    expect([...privateValuesOf(camera)]).toEqual(expect.arrayContaining(['porch-cam.example', 'talker', 'S3ntinel-talk']))
  })

  it('finds the camera\'s own values, also a password with an @ in it', () => {
    const values = privateValuesOf({
      serialNumber: 'SN123456',
      videoConfig: { source: '-i rtsp://kim:p@ss!word@cam.example:554/live?user=bob&pwd=hunter2' },
      onvif: { address: 'http://10.1.2.3/onvif/device_service', username: 'onvifuser', password: 'secret1', deviceId: 'urn:uuid:1' },
    })
    expect([...values].sort()).toEqual(['10.1.2.3', 'SN123456', 'bob', 'cam.example', 'hunter2', 'onvifuser', 'p@ss!word', 'secret1', 'urn:uuid:1', 'kim'].sort())
    expect(privateIn('notes about hunter2 at 10.0.0.1', values)).toEqual(['hunter2', '10.0.0.1'])
    expect(privateIn('"cameras": [ { "name": "Kimono" } ]', new Set(['cam', 'kim']))).toEqual([])
  })
})
