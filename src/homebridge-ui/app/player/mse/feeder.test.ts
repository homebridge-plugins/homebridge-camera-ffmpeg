import { describe, expect, it } from 'vitest'

import { SourceFeeder } from './feeder.js'

/** A source buffer that takes a while for each operation, and can be full. */
class FakeSourceBuffer extends EventTarget {
  updating = false
  mode = 'segments'
  readonly log: Array<string> = []
  start = 0
  end = 0
  full = false
  get buffered() {
    return { length: this.end > this.start ? 1 : 0, start: () => this.start, end: () => this.end }
  }

  appendBuffer(data: ArrayBuffer): void {
    if (this.full) {
      this.full = false
      throw new DOMException('Full', 'QuotaExceededError')
    }
    this.run(`append ${data.byteLength}`, () => {
      this.end += data.byteLength / 10
    })
  }

  remove(start: number, end: number): void {
    this.run(`remove ${start}-${end}`, () => {
      this.start = Math.max(this.start, end)
    })
  }

  private run(what: string, then: () => void): void {
    if (this.updating) {
      throw new DOMException('Busy', 'InvalidStateError')
    }
    this.updating = true
    this.log.push(what)
    setTimeout(() => {
      then()
      this.updating = false
      this.dispatchEvent(new Event('updateend'))
    }, 1)
  }
}

function setUp() {
  const buffer = new FakeSourceBuffer()
  const source = { readyState: 'open', addSourceBuffer: () => buffer } as unknown as MediaSource
  const appended: Array<[number, number]> = []
  const errors: Array<string> = []
  const feeder = new SourceFeeder(source, { appended: (n, end) => appended.push([n, end]), error: message => errors.push(message) })
  return { buffer, feeder, appended, errors }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 30))

describe('the source feeder', () => {
  it('appends one fragment at a time, in order, in sequence mode, and says where each ends', async () => {
    const { buffer, feeder, appended } = setUp()
    feeder.open('video/mp4; codecs="avc1.42C00A"')
    expect(buffer.mode).toBe('sequence')
    feeder.append(1, true, new ArrayBuffer(10))
    feeder.append(2, false, new ArrayBuffer(20))
    feeder.append(3, false, new ArrayBuffer(10))
    await settle()
    expect(buffer.log).toEqual(['append 10', 'append 20', 'append 10'])
    expect(appended).toEqual([[1, 1], [2, 3], [3, 4]])
  })

  it('removes what was played once the appends before it are in', async () => {
    const { buffer, feeder } = setUp()
    feeder.open('video/mp4')
    feeder.append(1, true, new ArrayBuffer(50))
    feeder.trim(2)
    feeder.trim(0)
    feeder.append(2, false, new ArrayBuffer(10))
    await settle()
    expect(buffer.log).toEqual(['append 50', 'remove 0-2', 'append 10'])
  })

  it('lets go of everything before the newest keyframe when the buffer is full, then appends again', async () => {
    const { buffer, feeder, appended, errors } = setUp()
    feeder.open('video/mp4')
    feeder.append(1, true, new ArrayBuffer(50))
    feeder.append(2, false, new ArrayBuffer(50))
    feeder.append(3, true, new ArrayBuffer(10))
    await settle()
    buffer.full = true
    feeder.append(4, false, new ArrayBuffer(10))
    await settle()
    // Short of the keyframe at 10 s, as a source buffer removes on to the next keyframe.
    expect(buffer.log).toEqual(['append 50', 'append 50', 'append 10', 'remove 0-9.99', 'append 10'])
    expect(appended.map(([n]) => n)).toEqual([1, 2, 3, 4])
    expect(errors).toEqual([])
  })

  it('says the buffer is full when there is no keyframe to let go up to', async () => {
    const { buffer, feeder, errors } = setUp()
    feeder.open('video/mp4')
    feeder.append(1, true, new ArrayBuffer(50))
    await settle()
    buffer.full = true
    feeder.append(2, false, new ArrayBuffer(10))
    await settle()
    expect(buffer.log).toEqual(['append 50'])
    expect(errors).toEqual(['Full'])
  })

  it('says when the browser cannot take the type', () => {
    const errors: Array<string> = []
    const source = {
      readyState: 'open',
      addSourceBuffer: () => {
        throw new DOMException('Unsupported type', 'NotSupportedError')
      },
    } as unknown as MediaSource
    new SourceFeeder(source, { appended: () => {}, error: message => errors.push(message) }).open('video/mp4; codecs="hvc1.1.6.L93.B0"')
    expect(errors).toEqual(['Unsupported type'])
  })
})
