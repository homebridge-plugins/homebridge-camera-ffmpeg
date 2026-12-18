import { describe, expect, it, vi } from 'vitest'

import { changes } from './diff.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/diff.ts loaded homebridge')
})

describe('what changed', () => {
  it('is each setting that was added, removed or changed', () => {
    const before = { name: 'A', motionTimeout: 1, videoConfig: { source: '-i x', maxFPS: 15, maxWidth: '1280' }, mqtt: { motionTopic: 'a', motionMessage: 'on' } }
    const after = { name: 'A', motionTimeout: 5, videoConfig: { source: '-i x', maxWidth: 1280, audio: true }, switches: true }
    expect(changes(before, after)).toEqual([
      { path: ['mqtt', 'motionTopic'], kind: 'removed' },
      { path: ['mqtt', 'motionMessage'], kind: 'removed' },
      { path: ['motionTimeout'], kind: 'changed' },
      { path: ['videoConfig', 'maxFPS'], kind: 'removed' },
      { path: ['videoConfig', 'maxWidth'], kind: 'changed' },
      { path: ['videoConfig', 'audio'], kind: 'added' },
      { path: ['switches'], kind: 'added' },
    ])
  })

  it('is nothing between equal values, and the whole value between other kinds', () => {
    expect(changes({ a: [1, 2] }, { a: [1, 2] })).toEqual([])
    expect(changes({ a: [1, 2] }, { a: [2, 1] })).toEqual([{ path: ['a'], kind: 'changed' }])
    expect(changes({ a: {} }, { a: 'x' })).toEqual([{ path: ['a'], kind: 'changed' }])
    expect(changes({}, { a: {} })).toEqual([{ path: ['a'], kind: 'added' }])
    expect(changes(undefined, 1)).toEqual([{ path: [], kind: 'added' }])
  })
})
