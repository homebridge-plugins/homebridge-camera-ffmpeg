import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CameraStatusKeeper, cameraStatusPath, readCameraStatus, saysBroken, WRITE_DELAY, WRITE_GAP } from './cameraStatus.js'

describe('the cameras\' status', () => {
  let storage: string
  let keeper: CameraStatusKeeper
  const start = new Date('2026-12-22T08:00:00.000Z')
  const written = (): any => JSON.parse(readFileSync(cameraStatusPath(storage), 'utf8'))
  /** Lets `ms` pass, and a write that is due finish. */
  async function pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
    await (keeper as any).writing
  }

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-status-'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'], now: start })
    keeper = new CameraStatusKeeper(storage)
  })

  afterEach(() => {
    keeper.stop()
    vi.useRealTimers()
    rmSync(storage, { recursive: true, force: true })
  })

  it('is written with what each part of the plugin told', async () => {
    const porch = keeper.camera('Porch')
    porch.snapshot('address')
    porch.motion()
    porch.events('connecting')
    porch.events('listening')
    porch.recording('recorded')
    porch.recording('empty')
    keeper.camera('Yard').doorbell()
    keeper.camera('Yard').broken()
    keeper.camera('Yard').broken()
    await pass(WRITE_DELAY)
    const at = start.toISOString()
    expect(written()).toEqual({
      schema: 1,
      pid: process.pid,
      startedAt: at,
      writtenAt: new Date(start.getTime() + WRITE_DELAY).toISOString(),
      cameras: {
        Porch: { snapshot: { from: 'address', since: at }, motion: at, events: { state: 'listening', since: at, losses: 0 }, recordings: { recorded: 1, empty: 1, last: at, lastEmpty: at } },
        Yard: { doorbell: at, broken: { runs: 2, last: at } },
      },
    })
    expect(readdirSync(dirname(cameraStatusPath(storage)))).toEqual(['status.json'])
  })

  it('says since when snapshots come from there, and that they fail until one works', async () => {
    const porch = keeper.camera('Porch')
    const minute = 60_000
    const time = (minutes: number): string => new Date(start.getTime() + minutes * minute).toISOString()
    porch.snapshot('address')
    await pass(minute)
    porch.snapshot('address')
    porch.snapshot()
    await pass(minute)
    porch.snapshot()
    await pass(minute)
    expect(written().cameras.Porch.snapshot).toEqual({ from: 'address', since: time(0), failing: time(1) })
    porch.snapshot('address')
    await pass(minute)
    expect(written().cameras.Porch.snapshot).toEqual({ from: 'address', since: time(0) })
    porch.snapshot('video')
    await pass(minute)
    expect(written().cameras.Porch.snapshot).toEqual({ from: 'video', since: time(4) })
  })

  it('counts each loss of the events', () => {
    const porch = keeper.camera('Porch')
    for (const state of ['connecting', 'listening', 'lost', 'listening', 'lost'] as const) {
      porch.events(state)
    }
    expect((keeper as any).cameras.Porch.events).toMatchObject({ state: 'lost', losses: 2 })
  })

  it('is written once for changes close together, and not at all for a snapshot that says nothing new', async () => {
    const write = vi.spyOn(keeper as any, 'write')
    const porch = keeper.camera('Porch')
    porch.snapshot('address')
    porch.motion()
    await pass(WRITE_DELAY)
    expect(write).toHaveBeenCalledTimes(1)
    porch.motion()
    await pass(WRITE_GAP - 1)
    expect(write).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(write).toHaveBeenCalledTimes(2)
    porch.snapshot('address')
    await pass(10 * WRITE_GAP)
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('is gone once Homebridge stops, also with a write under way', async () => {
    keeper.start()
    await pass(WRITE_DELAY)
    expect(await readCameraStatus(storage)).toMatchObject({ cameras: {} })
    keeper.camera('Porch').motion()
    await vi.advanceTimersByTimeAsync(WRITE_GAP)
    keeper.stop()
    await (keeper as any).writing
    keeper.camera('Porch').motion()
    await pass(WRITE_GAP)
    expect(existsSync(cameraStatusPath(storage))).toBe(false)
    expect(readdirSync(dirname(cameraStatusPath(storage)))).toEqual([])
  })

  it('does without a storage folder, and with one it cannot write to', async () => {
    const nowhere = new CameraStatusKeeper()
    nowhere.camera('Porch').motion()
    nowhere.stop()

    const file = join(storage, 'file')
    writeFileSync(file, '')
    const onError = vi.fn()
    keeper = new CameraStatusKeeper(file, onError)
    keeper.start()
    await pass(WRITE_DELAY)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('is read only from a plugin that still runs, and in a form this version knows', async () => {
    const put = (content: string): void => {
      mkdirSync(dirname(cameraStatusPath(storage)), { recursive: true })
      writeFileSync(cameraStatusPath(storage), content)
    }
    const file = { schema: 1, pid: process.pid, startedAt: start.toISOString(), writtenAt: start.toISOString(), cameras: { Porch: {} } }
    expect(await readCameraStatus(storage)).toBeUndefined()
    put(JSON.stringify(file))
    expect(await readCameraStatus(storage)).toEqual(file)
    const ended = spawnSync(process.execPath, ['-e', '']).pid
    for (const other of [{ ...file, pid: ended }, { ...file, pid: 0 }, { ...file, pid: -1 }, { ...file, schema: 2 }, { ...file, cameras: null }, null]) {
      put(JSON.stringify(other))
      expect(await readCameraStatus(storage)).toBeUndefined()
    }
    put('{ "schema": 1')
    expect(await readCameraStatus(storage)).toBeUndefined()
  })
})

describe('video that arrives broken', () => {
  it('is told by a decoder that misses parts of a picture, not by one that waits for the first', () => {
    for (const line of [
      '[h264 @ 0x5581] error while decoding MB 55 20, bytestream -5',
      '[h264 @ 0x5581] [error] concealing 1234 DC, 1234 AC, 1234 MV errors in P frame',
    ]) {
      expect(saysBroken(line)).toBe(true)
    }
    for (const line of [
      '[h264 @ 0x5581] non-existing PPS 0 referenced',
      '[h264 @ 0x5581] decode_slice_header error',
      '[h264 @ 0x5581] no frame!',
      'Error opening input files: Connection refused',
    ]) {
      expect(saysBroken(line)).toBe(false)
    }
  })
})
