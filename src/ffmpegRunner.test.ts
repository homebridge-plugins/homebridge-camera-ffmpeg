import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process, { execPath } from 'node:process'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FfmpegRun, killAllFfmpeg, killFfmpegAtExit, runningFfmpegCount, stopAllFfmpeg } from './ffmpegRunner.js'

// Stand-ins for FFmpeg, named by what they do when asked to stop.
const scripts = {
  // Quits on "q", like FFmpeg.
  polite: `process.stdin.on('data', d => String(d).includes('q') && process.exit(0)); setInterval(() => {}, 1000)`,
  // Ignores "q" and SIGTERM, like a hung FFmpeg.
  stuck: `process.on('SIGTERM', () => {}); process.stdin.resume(); setInterval(() => {}, 1000)`,
  // Exits at once without reading its input.
  quick: `process.stderr.write('line one\\nline two\\n'); process.exit(3)`,
  // Writes to the extra pipes, as FFmpeg does with -progress pipe:3.
  piped: `require('node:fs').writeSync(3, 'three'); require('node:fs').writeSync(4, 'four'); process.exit(0)`,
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

  it('gives FFmpeg more pipes', async () => {
    const run = new FfmpegRun({ path: path('piped'), args: [], extraPipes: 2 })
    const read = (fd: number) => new Promise<string>((resolve) => {
      let text = ''
      run.pipe(fd)!.on('data', (data: Buffer) => {
        text += data
      }).on('end', () => resolve(text))
    })
    expect(await Promise.all([read(3), read(4)])).toEqual(['three', 'four'])
    expect(await run.exited).toMatchObject({ code: 0 })
    expect(run.pipe(5)).toBeUndefined()
    expect(run.pipe(1)).toBeUndefined()
  })

  it('kills every FFmpeg at once, even one that ignores a request to stop', async () => {
    const runs = [new FfmpegRun({ path: path('stuck'), args: [] }), new FfmpegRun({ path: path('polite'), args: [] })]
    await Promise.all(runs.map(run => new Promise(resolve => run.process.once('spawn', resolve))))
    killAllFfmpeg()
    expect((await Promise.all(runs.map(run => run.exited))).map(exit => exit.signal)).toEqual(['SIGKILL', 'SIGKILL'])
    expect(runningFfmpegCount()).toBe(0)
  })

  it('kills what still runs when the process exits, set up once however often it is asked', async () => {
    killFfmpegAtExit()
    killFfmpegAtExit()
    expect(process.listeners('exit').filter(listener => listener === killAllFfmpeg)).toHaveLength(1)
  })

  // A plugin process that asks its FFmpeg to stop and exits at once, as a child bridge does after
  // its teardown, with an FFmpeg that ignores the request. It prints that FFmpeg's process ID.
  // Node runs the TypeScript module itself where it can strip the types.
  it.skipIf(!process.features.typescript)('leaves no FFmpeg behind when the process exits', async () => {
    const runner = new URL('./ffmpegRunner.ts', import.meta.url).href
    const plugin = join(dir, 'plugin.mjs')
    writeFileSync(plugin, `import { FfmpegRun, killFfmpegAtExit, stopAllFfmpeg } from ${JSON.stringify(runner)}
if (process.argv[2] === 'kill') killFfmpegAtExit()
const run = new FfmpegRun({ path: ${JSON.stringify(path('stuck'))}, args: [] })
run.process.once('spawn', () => {
  process.stdout.write(String(run.process.pid))
  stopAllFfmpeg()
  process.exit(0)
})
`)
    const leftBehind = async (mode: string): Promise<boolean> => {
      const pid = Number(await new Promise<string>((resolve, reject) => {
        execFile(execPath, [plugin, mode], (error, stdout) => error ? reject(error) : resolve(stdout))
      }))
      expect(pid).toBeGreaterThan(0)
      const alive = (): boolean => {
        try {
          process.kill(pid, 0)
          return true
        } catch {
          return false
        }
      }
      for (let wait = 0; wait < 20 && alive(); wait++) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      const stillThere = alive()
      if (stillThere) {
        process.kill(pid, 'SIGKILL')
      }
      return stillThere
    }
    // Without it, the FFmpeg outlives the process: what this guards against.
    expect(await leftBehind('keep')).toBe(true)
    expect(await leftBehind('kill')).toBe(false)
  })

  it('stops every FFmpeg at shutdown', async () => {
    const runs = [new FfmpegRun({ path: path('polite'), args: [] }), new FfmpegRun({ path: path('polite'), args: [] })]
    expect(runningFfmpegCount()).toBe(2)
    stopAllFfmpeg()
    await Promise.all(runs.map(run => run.exited))
    expect(runningFfmpegCount()).toBe(0)
  })
})
