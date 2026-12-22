import type { API, CameraRecordingConfiguration, HAP } from 'homebridge'

import type { Logger } from './logger.js'
import type { VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'

import { copyFault, fragmentStart, readVideoTrack } from './recordingCopy.js'
import { parseFragmentedMP4, RecordingDelegate } from './recordingDelegate.js'

// A recording the bundled FFmpeg wrote: H.264, 96x64, three fragments.
const recording = readFileSync(new URL('./ffmpeg/fixtures/recording.mp4', import.meta.url))
const init = recording.subarray(0, recording.indexOf('moof', 0, 'latin1') - 4)

/** The recording with some bytes changed, as another camera would send it. */
function changed(change: (data: Buffer) => void): Buffer {
  const data = Buffer.from(recording)
  change(data)
  return data
}
const asH265 = changed(data => data.write('hvc1', data.indexOf('avc1', data.indexOf('stsd', 0, 'latin1'), 'latin1'), 'latin1'))
const asHigh10 = changed((data) => {
  data[data.indexOf('avcC', 0, 'latin1') + 5] = 110
})
/** Its keyframes as far apart as given, in seconds. */
function withKeyframesApart(seconds: number): Buffer {
  const track = readVideoTrack(init)!
  return changed((data) => {
    let fragment = 0
    for (let at = data.indexOf('moof', 0, 'latin1'); at > 0; at = data.indexOf('moof', at + 4, 'latin1')) {
      const tfdt = data.indexOf('tfdt', at, 'latin1')
      data.writeBigUInt64BE(BigInt(fragment++ * seconds * track.timescale), tfdt + 8)
    }
  })
}

describe('the camera\'s own video in a recording', () => {
  it('is read from the initialization segment', () => {
    expect(readVideoTrack(init)).toMatchObject({ trackId: 1, format: 'avc1', width: 96, height: 64, profile: 66 })
    expect(readVideoTrack(init.subarray(0, 40).subarray(0, init.readUInt32BE(0)))).toBeUndefined()
  })

  it('fits as H.264 of a profile and size HomeKit asked for, and else says why not', () => {
    const track = readVideoTrack(init)!
    expect(copyFault(track, 96, 64)).toBeUndefined()
    expect(copyFault({ ...track, width: 1920, height: 1080, profile: 100 }, 1920, 1080)).toBeUndefined()
    expect(copyFault({ ...track, width: 2304, height: 1296 }, 1920, 1080)).toBe('2304x1296, more than the 1920x1080 HomeKit asked for')
    expect(copyFault({ ...track, width: 1080, height: 1920 }, 1920, 1080)).toBe('1080x1920, more than the 1920x1080 HomeKit asked for')
    expect(copyFault({ ...track, format: 'hev1', profile: undefined }, 1920, 1080)).toBe('H.265, and recordings take H.264 only')
    expect(copyFault({ ...track, profile: 110 }, 1920, 1080)).toBe('H.264 of a profile recordings do not take (110)')
    expect(copyFault(undefined, 1920, 1080)).toBe('no video the plugin can read')
  })

  it('says when each fragment starts', async () => {
    const track = readVideoTrack(init)!
    const starts: Array<number | undefined> = []
    let moof: Buffer | undefined
    try {
      for await (const { header, data, type } of parseFragmentedMP4(Readable.from([withKeyframesApart(7)], { objectMode: false }))) {
        if (type === 'moof') {
          moof = Buffer.concat([header, data])
        } else if (type === 'mdat') {
          starts.push(fragmentStart(moof!, track))
        }
      }
    } catch {
      // The end of the file.
    }
    expect(starts).toEqual([0, 7, 14])
  })
})

describe('recordings with recordingCopy', () => {
  const configuration = {
    audioCodec: { type: 0, samplerate: 32, bitrate: 24, audioChannels: 1 },
    videoCodec: { parameters: { profile: 0, level: 0, bitRate: 16 }, resolution: [96, 64, 10] },
    mediaContainerConfiguration: { fragmentLength: 4000 },
  } as unknown as CameraRecordingConfiguration

  /** A delegate whose FFmpeg gives the camera's own video as `camera`, and a converted one as `converted`. */
  function create(camera: Buffer, videoConfig: Partial<VideoConfig> = {}, converted = recording) {
    const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }
    const delegate = new RecordingDelegate(log as unknown as Logger, 'Cam', { source: '-i rtsp://camera', audio: true, recordingCopy: true, ...videoConfig }, { on: vi.fn() } as unknown as API, {} as HAP, 'ffmpeg')
    const runs: Array<Array<string>> = []
    vi.spyOn(delegate as any, 'startFFMPegFragmetedMP4Session').mockImplementation(async (...args: Array<unknown>) => {
      const output = args[2] as Array<string>
      runs.push(output)
      return {
        run: { process: { pid: 1 }, running: true, stopping: false, stop: vi.fn(), kill: vi.fn() },
        generator: parseFragmentedMP4(Readable.from([output.includes('copy') ? camera : converted], { objectMode: false })),
      }
    })
    const record = async (config = configuration): Promise<Buffer> => {
      const yielded: Array<Buffer> = []
      for await (const fragment of delegate.handleFragmentsRequests(config, 1)) {
        yielded.push(fragment)
      }
      return Buffer.concat(yielded)
    }
    return { log, runs, record, how: () => runs.map(run => run.includes('copy') ? 'copy' : 'convert') }
  }
  const whole = recording.subarray(0, recording.lastIndexOf('mfra', recording.length, 'latin1') - 4)

  it('take it as it is, with the sound as HomeKit asks for it', async () => {
    const { runs, record, log } = create(recording)
    expect(await record()).toEqual(whole)
    expect(runs).toHaveLength(1)
    expect(runs[0]!.slice(-4)).toEqual(['-sn', '-dn', '-vcodec', 'copy'])
    expect(runs[0]).toContain('aac')
    expect(runs[0]!.join(' ')).not.toMatch(/-filter|-fpsmax|-r |-g |-b:v/)
    expect(log.info).not.toHaveBeenCalled()
  })

  it('are converted for a camera whose video does not fit, from the first one on, with one line in the log', async () => {
    for (const [camera, why] of [[asH265, 'H.265, and recordings take H.264 only'], [asHigh10, 'H.264 of a profile recordings do not take (110)']] as const) {
      const { record, how, log } = create(camera)
      // Nothing of the camera's own video goes out.
      expect(await record()).toEqual(whole)
      expect(how()).toEqual(['copy', 'convert'])
      await record()
      expect(how()).toEqual(['copy', 'convert', 'convert'])
      expect(log.info).toHaveBeenCalledTimes(1)
      expect(log.info).toHaveBeenCalledWith(`HKSV: The camera sends ${why}. Recordings are converted from now on, until Homebridge restarts, though recordingCopy is on.`, 'Cam')
    }
    const small = create(recording)
    await small.record({ ...configuration, videoCodec: { ...configuration.videoCodec, resolution: [64, 48, 10] } } as unknown as CameraRecordingConfiguration)
    expect(small.how()).toEqual(['copy', 'convert'])
  })

  it('are converted with a videoFilter that applies to them, as its crop or mask would be left out', async () => {
    const masked = create(recording, { videoFilter: 'drawbox=0:0:10:10:black:fill' })
    await masked.record()
    expect(masked.how()).toEqual(['convert'])
    for (const videoFilter of ['none', '', 'scale_vaapi=w=640:h=360']) {
      const plain = create(recording, { videoFilter })
      await plain.record()
      expect(plain.how()).toEqual(['copy'])
    }
  })

  it('are converted after one whose keyframes were too far apart, which itself goes on', async () => {
    const steady = create(withKeyframesApart(4))
    await steady.record()
    await steady.record()
    expect(steady.how()).toEqual(['copy', 'copy'])

    const far = withKeyframesApart(8)
    const { record, how, log } = create(far)
    expect(await record()).toEqual(far.subarray(0, whole.length))
    await record()
    expect(how()).toEqual(['copy', 'convert'])
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/^HKSV: The camera's keyframes are 8 seconds or more apart, .* set a shorter keyframe interval/), 'Cam')
  })

  it('are converted once FFmpeg could not copy the video twice in a row, and could convert it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { record, how, log } = create(Buffer.alloc(0))
      for (let count = 0; count < 3; count++) {
        const recorded = record()
        await vi.advanceTimersByTimeAsync(count < 2 ? 1000 : 0)
        await vi.runAllTimersAsync()
        expect(await recorded).toEqual(whole)
      }
      expect(how()).toEqual(['copy', 'convert', 'copy', 'convert', 'convert'])
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining('FFmpeg could not record the camera\'s own video twice in a row'), 'Cam')
    } finally {
      vi.useRealTimers()
    }
  })

  it('ask a camera at most three times: its own video did not fit, and it then gave nothing twice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { record, how, log } = create(asH265, {}, Buffer.alloc(0))
      const recorded = record()
      await vi.runAllTimersAsync()
      expect(await recorded).toEqual(Buffer.alloc(0))
      expect(how()).toEqual(['copy', 'convert', 'convert'])
      expect(log.error).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('are converted without it', async () => {
    const { record, how } = create(recording, { recordingCopy: false })
    await record()
    expect(how()).toEqual(['convert'])
  })
})
