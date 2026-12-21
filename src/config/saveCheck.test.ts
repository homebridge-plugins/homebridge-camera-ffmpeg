import { describe, expect, it, vi } from 'vitest'

import { addCamera, loadConfig, setValue } from './patch.js'
import { saveProblems } from './saveCheck.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/saveCheck.ts loaded homebridge')
})

const CONFIG = [{
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } },
    { name: 'Attic', videoConfig: {} },
    { name: 'Attic', videoConfig: { source: '-i x' } },
    { videoConfig: { source: '-i y' } },
  ],
}]

describe('what keeps the user from saving', () => {
  it('is nothing in a config as loaded, whatever the plugin thinks of it', () => {
    expect(saveProblems(loadConfig(CONFIG))).toEqual([])
  })

  it('is a problem in a camera the user changed or added', () => {
    let draft = setValue(loadConfig(CONFIG), ['cameras', 1, 'motion'], true)
    draft = setValue(draft, ['cameras', 0, 'name'], ' ')
    draft = addCamera(draft, { name: 'Front Door' })
    draft = addCamera(draft, { name: 'Shed', videoConfig: { source: '' } })
    expect(saveProblems(draft)).toEqual([
      { index: 0, name: '', code: 'nameMissing' },
      { index: 1, name: 'Attic', code: 'nameDuplicate' },
      { index: 1, name: 'Attic', code: 'sourceMissing' },
      { index: 4, name: 'Front Door', code: 'videoConfigMissing' },
      { index: 5, name: 'Shed', code: 'sourceMissing' },
    ])
  })
})
