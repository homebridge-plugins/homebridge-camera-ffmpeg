import type { RuntimeFacts } from './runtimeFacts.js'

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { modernCameraOffered, readRuntimeFacts, runtimeFactsPath, writeRuntimeFacts } from './runtimeFacts.js'

const facts: RuntimeFacts = {
  schema: 1,
  writtenAt: '2026-12-18T08:00:00.000Z',
  pid: 4242,
  pluginVersion: '4.4.0',
  homebridgeVersion: '2.5.1',
  hapVersion: '2.1.0',
  nodeVersion: '24.1.0',
  modernCameraSupported: false,
  ffmpeg: { path: '/usr/local/bin/ffmpeg' },
}

describe('runtime facts', () => {
  let storage: string

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-facts-'))
  })

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true })
  })

  function put(content: string): void {
    mkdirSync(dirname(runtimeFactsPath(storage)), { recursive: true })
    writeFileSync(runtimeFactsPath(storage), content)
  }

  it('are read back as written, from the plugin\'s own folder in the storage', async () => {
    await writeRuntimeFacts(storage, facts)
    expect(runtimeFactsPath(storage)).toBe(join(storage, 'camera-ffmpeg', 'runtime.json'))
    expect(await readRuntimeFacts(storage)).toEqual(facts)
    expect(JSON.parse(readFileSync(runtimeFactsPath(storage), 'utf8'))).toEqual(facts)
  })

  it('replace the file in one step and leave nothing else behind', async () => {
    await writeRuntimeFacts(storage, facts)
    await writeRuntimeFacts(storage, { ...facts, pid: 4243 })
    expect(readdirSync(join(storage, 'camera-ffmpeg'))).toEqual(['runtime.json'])
    expect((await readRuntimeFacts(storage))?.pid).toBe(4243)
  })

  it('reject where they cannot be written, for the plugin to note and carry on', async () => {
    writeFileSync(join(storage, 'camera-ffmpeg'), 'a file where the folder should be')
    await expect(writeRuntimeFacts(storage, facts)).rejects.toThrow()
  })

  it('are unknown when the file is missing, damaged or from another version of the format', async () => {
    expect(await readRuntimeFacts(storage)).toBeUndefined()
    expect(await readRuntimeFacts(join(storage, 'no such folder'))).toBeUndefined()
    for (const content of ['', '{', 'null', '[]', '"4.4.0"', JSON.stringify({ ...facts, schema: 2 }), JSON.stringify({ ...facts, pluginVersion: 450 }), JSON.stringify({ ...facts, modernCameraSupported: 'yes' }), JSON.stringify({ ...facts, ffmpeg: null })]) {
      put(content)
      expect(await readRuntimeFacts(storage), content).toBeUndefined()
    }
  })

  it('offer the newer camera form only when the running plugin of the same version said so', () => {
    expect(modernCameraOffered(undefined, '4.4.0')).toBe(false)
    expect(modernCameraOffered(facts, '4.4.0')).toBe(false)
    expect(modernCameraOffered({ ...facts, modernCameraSupported: true }, '4.4.0')).toBe(true)
    expect(modernCameraOffered({ ...facts, modernCameraSupported: true }, '4.5.0')).toBe(false)
  })
})
