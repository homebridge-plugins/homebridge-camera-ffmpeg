import type { API } from 'homebridge'

import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import registerPlatform from './index.js'
import { FfmpegPlatform } from './platform.js'
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js'

describe('registerPlatform', () => {
  it('should register the platform with homebridge', () => {
    const api = {
      registerPlatform: vi.fn(),
    } as unknown as API

    registerPlatform(api)

    expect(api.registerPlatform).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, FfmpegPlatform)
  })
})

describe('the package', () => {
  // npm 12 and later run a dependency's install script only when it is allowed. The Homebridge UI
  // allows the ones a plugin declares, and warns about them where it cannot.
  it('declares the install script that downloads its FFmpeg', () => {
    const json = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(json.allowScripts).toEqual({ 'ffmpeg-for-homebridge': true })
    expect(json.dependencies['ffmpeg-for-homebridge']).toBeDefined()
  })
})
