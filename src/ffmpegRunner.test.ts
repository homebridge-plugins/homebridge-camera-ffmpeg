import { Buffer } from 'node:buffer'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FfmpegRun, runningFfmpegCount, stopAllFfmpeg } from './ffmpegRunner.js'

// Stand-ins for FFmpeg, named by what they do when asked to stop.
const scripts = {
  // Quits on "q", like FFmpeg.
  polite: `process.stdin.on('data', d => String(d).includes('q') && process.exit(0)); setInterval(() => {}, 1000)`,
  // Ignores "q" and SIGTERM, like a hung FFmpeg.
  stuck: `process.on('SIGTERM', () => {}); process.stdin.resume(); setInterval(() => {}, 1000)`,
  // Exits at once without reading its input.
  quick: `process.stderr.write('line one\\nline two\\n'); process.exit(3)`,
}

describe('ffmpeg runner', () => {
  let dir: string
  const path = (name: keyof typeof scripts): string => join(dir, name)

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-runner-'))
    for (const [name, body] of Object.entries(scripts)) {
      writeFileSync(join(dir, name), `#!${execPath}\n${body}\n`)
      chmodSync(join(dir, name), 0o755)
    }
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('asks FFmpeg to quit with q', async () => {
    const run = new FfmpegRun({ path: path('polite'), args: [] })
    run.stop()
    expect(await run.exited).toMatchObject({ code: 0, signal: null })
    expect(run.running).toBe(false)
  })

  it('kills an FFmpeg that does not stop', async () => {
    const run = new FfmpegRun({ path: path('stuck'), args: [] })
    await new Promise(resolve => run.process.once('spawn', resolve))
    run.stop(200)
    expect(await run.exited).toMatchObject({ signal: 'SIGKILL' })
  })

  it('uses SIGTERM when stdin carries media', async () => {
    const run = new FfmpegRun({ path: path('polite'), args: [], quitOnStdin: false })
    await new Promise(resolve => run.process.once('spawn', resolve))
    run.stop()
    expect(await run.exited).toMatchObject({ signal: 'SIGTERM' })
  })

  it('survives writing to an FFmpeg that has exited', async () => {
    const lines: Array<string> = []
    const run = new FfmpegRun({ path: path('quick'), args: [], onStderrLine: line => lines.push(line) })
    expect(await run.exited).toMatchObject({ code: 3 })
    run.process.stdin!.end(Buffer.alloc(1024 * 1024))
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(lines).toEqual(['line one', 'line two'])
    run.stop()
  })

  it('reports an FFmpeg that cannot be started', async () => {
    const run = new FfmpegRun({ path: join(dir, 'missing'), args: [] })
    const exit = await run.exited
    expect(exit.error?.message).toContain('ENOENT')
    expect(runningFfmpegCount()).toBe(0)
  })

  it('stops every FFmpeg at shutdown', async () => {
    const runs = [new FfmpegRun({ path: path('polite'), args: [] }), new FfmpegRun({ path: path('polite'), args: [] })]
    expect(runningFfmpegCount()).toBe(2)
    stopAllFfmpeg()
    await Promise.all(runs.map(run => run.exited))
    expect(runningFfmpegCount()).toBe(0)
  })
})
