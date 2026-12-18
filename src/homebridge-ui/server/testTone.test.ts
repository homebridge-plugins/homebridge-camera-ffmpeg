import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ffmpegReason, TestToneService } from './testTone.js'

// A stand-in for FFmpeg: it records its arguments, then ends as the last of them asks: fails,
// keeps running until "q", or finishes.
const fakeFfmpeg = `#!${execPath}
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
writeFileSync(process.argv[1] + '.args', JSON.stringify(args))
const target = args[args.length - 3]
if (target.includes('fail')) {
  process.stderr.write('[info] Input #0, lavfi, from sine\\n')
  process.stderr.write('[rtp @ 0x1] [error] Connection to rtp://admin:secret@192.168.1.21:5656 failed: Connection refused\\n')
  process.stderr.write('[out#0/rtp @ 0x2] [error] Nothing was written into output file.\\n')
  process.exit(1)
}
if (target.includes('hang')) {
  process.stdin.on('data', data => String(data).includes('q') && process.exit(255))
  setInterval(() => {}, 1000)
} else {
  process.exit(0)
}
`

describe('play test tone', () => {
  let folder: string
  let ffmpeg: string

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'test-tone-'))
    ffmpeg = join(folder, 'ffmpeg')
    writeFileSync(ffmpeg, fakeFfmpeg)
    chmodSync(ffmpeg, 0o755)
  })

  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it('plays the beep through the speaker output, with FFmpeg as the saved config names it', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg })
    expect(await service.play({ returnAudioTarget: ' -codec:a pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://127.0.0.1:5656 ' })).toEqual({ ok: true })
    const args = JSON.parse(readFileSync(`${ffmpeg}.args`, 'utf8')) as Array<string>
    expect(args.slice(0, 6)).toEqual(['-hide_banner', '-re', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=16000:duration=2'])
    expect(args.slice(6, -2)).toEqual(['-codec:a', 'pcm_mulaw', '-ar', '8000', '-ac', '1', '-f', 'rtp', 'rtp://127.0.0.1:5656'])
  })

  it('says FFmpeg\'s last error, without the password in it', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg })
    const answer = await service.play({ returnAudioTarget: '-f rtp rtp://fail' })
    expect(answer).toEqual({ ok: false, kind: 'failed', message: 'Connection to rtp://admin:***@192.168.1.21:5656 failed: Connection refused' })
  })

  it('plays one tone at a time, and stops one that does not end', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg, timeoutMs: 500 })
    const first = service.play({ returnAudioTarget: '-f rtp rtp://hang' })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await service.play({ returnAudioTarget: '-f rtp rtp://127.0.0.1:5656' })).toEqual({ ok: false, kind: 'busy' })
    expect(await first).toEqual({ ok: false, kind: 'timeout' })
  })

  it('needs a speaker output and an FFmpeg', async () => {
    expect(await new TestToneService({ ffmpegPath: async () => ffmpeg }).play({ returnAudioTarget: '  ' })).toEqual({ ok: false, kind: 'no-target' })
    expect(await new TestToneService({ ffmpegPath: async () => ffmpeg }).play({ returnAudioTarget: ['-f', 'rtp'] })).toEqual({ ok: false, kind: 'no-target' })
    const missing = await new TestToneService({ ffmpegPath: async () => join(folder, 'missing') }).play({ returnAudioTarget: '-f rtp rtp://127.0.0.1:5656' })
    expect(missing).toMatchObject({ ok: false, kind: 'no-ffmpeg' })
  })

  it('finds the line that says why', () => {
    expect(ffmpegReason(['[info] a', '[error] b', '[info] c'])).toBe('b')
    expect(ffmpegReason(['[tcp @ 0x1] [error] Connection refused', '[out#0/rtsp @ 0x2] [error] Nothing was written into output file.'])).toBe('Connection refused')
    expect(ffmpegReason(['[aost#0:0 @ 0x1] [fatal] Unknown encoder \'nosuch\'', '[fatal] Error opening output files: Encoder not found'])).toBe('Unknown encoder \'nosuch\'')
    expect(ffmpegReason(['[info] a', '[warning] only this'])).toBe('only this')
    expect(ffmpegReason([])).toBeUndefined()
  })
})
