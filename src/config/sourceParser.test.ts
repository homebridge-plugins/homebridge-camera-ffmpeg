import { describe, expect, it, vi } from 'vitest'

import { splitArgs } from '../ffmpeg/splitArgs.js'
import { docStrings } from './docSamples.test.helper.js'
import { parseSource, parseStillImageSource, serializeSource, sourceAddress, tcpMayHelp, transportOf, withTransport } from './sourceParser.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/sourceParser.ts loaded homebridge')
})

function count<T>(items: Array<T>, key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) {
    counts[key(item)] = (counts[key(item)] ?? 0) + 1
  }
  return counts
}

describe('sources shared in docs/_configs (RT-5)', () => {
  const sources = docStrings('source')

  it('shows 163 of the 177 sources as fields and keeps 14 as text', () => {
    expect(sources).toHaveLength(177)
    const outcome = count(sources, ({ value }) => {
      const { fields, kept } = parseSource(value)
      return fields ? fields.kind : kept.code
    })
    expect(outcome).toEqual({ url: 153, device: 10, severalInputs: 8, noInput: 3, unknownOption: 3 })
  })

  it('names the option it does not know', () => {
    const unknown = sources.map(({ value }) => parseSource(value).kept).filter(kept => kept?.code === 'unknownOption')
    expect(unknown.map(kept => kept.option).sort()).toEqual(['-loop', '-timestamps', '-xerror'])
  })

  it('gives back the same arguments for every source it shows as fields', () => {
    let identical = 0
    for (const { value } of sources) {
      const { fields } = parseSource(value)
      if (fields) {
        expect(splitArgs(serializeSource(fields))).toEqual(splitArgs(value))
        identical += serializeSource(fields) === value ? 1 : 0
      }
    }
    // The other four differ in spacing only.
    expect(identical).toBe(159)
  })

  it('reads the user name, the transport and what follows the address', () => {
    const fields = sources.map(({ value }) => parseSource(value).fields).filter(found => found !== undefined)
    expect(fields.filter(found => found.kind === 'url' && found.username !== undefined)).toHaveLength(110)
    expect(fields.filter(found => transportOf(found) !== undefined)).toHaveLength(56)
    expect(fields.filter(found => found.optionsAfterInput.length > 0)).toHaveLength(8)
    expect(count(fields.filter(found => found.kind === 'url'), found => found.scheme.toLowerCase())).toEqual({ rtsp: 123, http: 28, rtsps: 1, rtmp: 1 })
  })

  it('reads 117 of the 121 still image sources', () => {
    const stills = docStrings('stillImageSource')
    expect(stills).toHaveLength(121)
    const outcome = count(stills, ({ value }) => {
      const still = parseStillImageSource(value)
      return still.address ? 'address' : still.fields ? 'fields' : 'text'
    })
    expect(outcome).toEqual({ fields: 114, address: 3, text: 4 })
  })

  it('does not throw on the other FFmpeg settings', () => {
    for (const key of ['subSource', 'returnAudioTarget'] as const) {
      for (const { value } of docStrings(key)) {
        expect(() => parseSource(value)).not.toThrow()
      }
    }
  })
})

describe('parseSource', () => {
  it('splits an RTSP address into its parts', () => {
    const { fields } = parseSource('-rtsp_transport tcp -re -i rtsp://admin:secret@192.168.1.21:554/Streaming/Channels/101?a=b#c')
    expect(fields).toEqual({
      kind: 'url',
      scheme: 'rtsp',
      username: 'admin',
      password: 'secret',
      host: '192.168.1.21',
      port: '554',
      rest: '/Streaming/Channels/101?a=b#c',
      inputOptions: [['-rtsp_transport', 'tcp'], ['-re']],
      optionsAfterInput: [],
    })
  })

  it('ends the user info at the last @, so a password may hold one', () => {
    const { fields } = parseSource('-i rtsp://admin:p@ss:w@rd@camera/stream')
    expect(fields).toMatchObject({ username: 'admin', password: 'p@ss:w@rd', host: 'camera' })
    expect(serializeSource(fields!)).toBe('-i rtsp://admin:p@ss:w@rd@camera/stream')
  })

  it('tells an empty password from none, and an empty port from none', () => {
    for (const source of ['-i rtsp://admin@camera/', '-i rtsp://admin:@camera/', '-i rtsp://@camera', '-i rtsp://camera:/x', '-i http://[fe80::1]:8080/video']) {
      const { fields } = parseSource(source)
      expect(serializeSource(fields!)).toBe(source)
    }
    expect(parseSource('-i rtsp://admin@camera/').fields).not.toHaveProperty('password')
    expect(parseSource('-i rtsp://admin:@camera/').fields).toMatchObject({ password: '' })
    expect(parseSource('-i http://[fe80::1]:8080/video').fields).toMatchObject({ host: '[fe80::1]', port: '8080' })
  })

  it('leaves percent-encoding as written', () => {
    expect(parseSource('-i rtsp://user:p%40ss@camera/a%20b').fields).toMatchObject({ password: 'p%40ss', rest: '/a%20b' })
  })

  it('takes devices and files as one field', () => {
    expect(parseSource('-f v4l2 -video_size 1280x720 -i /dev/video0').fields).toEqual({
      kind: 'device',
      input: '/dev/video0',
      inputOptions: [['-f', 'v4l2'], ['-video_size', '1280x720']],
      optionsAfterInput: [],
    })
  })

  it('keeps what follows the address', () => {
    const { fields } = parseSource('-i rtsp://camera/stream -vf scale=1280:720 -an')
    expect(fields?.optionsAfterInput).toEqual(['-vf', 'scale=1280:720', '-an'])
  })

  it('takes a negative number as a value, not as an option', () => {
    expect(parseSource('-itsoffset -0.5 -i rtsp://camera/stream').fields?.inputOptions).toEqual([['-itsoffset', '-0.5']])
  })

  it('keeps as text what it cannot show exactly', () => {
    expect(parseSource('rtsp://camera/stream').kept).toEqual({ code: 'noInput' })
    expect(parseSource('-I rtsp://camera/stream').kept).toEqual({ code: 'noInput' })
    expect(parseSource('-i a -i b').kept).toEqual({ code: 'severalInputs' })
    expect(parseSource('-re -i').kept).toEqual({ code: 'inputWithoutValue' })
    expect(parseSource('-made_up 1 -i rtsp://camera/stream').kept).toEqual({ code: 'unknownOption', option: '-made_up' })
    expect(parseSource('-rtsp_transport -i rtsp://camera/stream').kept).toEqual({ code: 'unknownOption', option: '-rtsp_transport' })
    expect(parseSource('-i rtsp://fe80::1:554/stream').kept).toEqual({ code: 'hostNotUnderstood' })
  })

  it('does not throw on anything a config may hold', () => {
    for (const odd of [undefined, null, 0, 554, true, [], {}, '', '   ', '-i', '\n-i\t', '-i ://', '-i rtsp://', '-i rtsp://@', '-i rtsp://:@:/', '-i -i -i', '🎥 -i 🎥']) {
      expect(() => parseSource(odd)).not.toThrow()
      expect(() => parseStillImageSource(odd)).not.toThrow()
    }
    expect(parseSource(554).kept).toEqual({ code: 'notText' })
    expect(parseSource('').kept).toEqual({ code: 'noInput' })
  })
})

describe('parseStillImageSource', () => {
  it('knows the addresses the plugin downloads itself', () => {
    expect(parseStillImageSource(' http://camera/snap.jpg ')).toEqual({ address: 'http://camera/snap.jpg' })
    expect(parseStillImageSource('-i http://camera/snap.jpg').fields).toMatchObject({ kind: 'url', host: 'camera' })
    expect(parseStillImageSource('http://camera/snap.jpg -vf hflip').kept).toEqual({ code: 'noInput' })
  })
})

describe('transport', () => {
  const { fields } = parseSource('-re -rtsp_transport udp -i rtsp://camera/stream')

  it('changes in place', () => {
    expect(transportOf(fields!)).toBe('udp')
    expect(serializeSource(withTransport(fields!, 'tcp'))).toBe('-re -rtsp_transport tcp -i rtsp://camera/stream')
  })

  it('is removed, and added first', () => {
    const without = withTransport(fields!, undefined)
    expect(transportOf(without)).toBeUndefined()
    expect(serializeSource(without)).toBe('-re -i rtsp://camera/stream')
    expect(serializeSource(withTransport(without, 'tcp'))).toBe('-rtsp_transport tcp -re -i rtsp://camera/stream')
  })
})

describe('a camera whose video arrives broken', () => {
  it.each([
    ['-i rtsp://camera/stream', true],
    ['-rtsp_transport udp -i rtsp://admin:secret@camera/stream', true],
    ['-rtsp_transport tcp -i rtsp://camera/stream', false],
    ['-rtsp_transport http -i rtsp://camera/stream', false],
    ['-i http://camera/stream.m3u8', false],
    ['-f v4l2 -i /dev/video0', false],
    ['keyword', false],
    [undefined, false],
  ])('may do better over TCP: %s, %s', (source, helps) => {
    expect(tcpMayHelp(source)).toBe(helps)
  })
})

describe('sourceAddress', () => {
  it('can leave out the user name and password', () => {
    const { fields } = parseSource('-i rtsp://admin:secret@camera:554/stream')
    expect(fields?.kind === 'url' && sourceAddress(fields, false)).toBe('rtsp://camera:554/stream')
  })
})
