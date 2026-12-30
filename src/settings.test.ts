import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { getVersion, missingBundledFfmpegNotice } from './settings.js'

vi.mock('fs')

describe('getVersion', () => {
  it('should return the version from package.json', () => {
    const mockVersion = '1.0.0'
    const mockPackageJson = JSON.stringify({ version: mockVersion })

    vi.mocked(readFileSync).mockReturnValue(mockPackageJson)

    const version = getVersion()
    expect(version).toBe(mockVersion)
  })

  it('should throw an error if package.json is invalid', () => {
    vi.mocked(readFileSync).mockReturnValue('invalid json')

    expect(() => getVersion()).toThrow(SyntaxError)
  })
})

describe('the FFmpeg that comes with the plugin', () => {
  it('says why it is missing and what to do, when no other FFmpeg is set up', () => {
    const notice = missingBundledFfmpegNotice(undefined, undefined)
    expect(notice).toContain('the ffmpeg on the PATH is used')
    expect(notice).toContain('npm 12')
    expect(notice).toContain('"allowScripts": { "ffmpeg-for-homebridge": true }')
    expect(notice).toContain('reinstall the plugin')
    expect(missingBundledFfmpegNotice('/plugin/node_modules/ffmpeg-for-homebridge/ffmpeg', undefined)).toBeUndefined()
    expect(missingBundledFfmpegNotice(undefined, '/usr/local/bin/ffmpeg')).toBeUndefined()
  })
})
