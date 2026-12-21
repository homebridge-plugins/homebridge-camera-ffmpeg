/**
 * Appends fragments to a MediaSource's one source buffer, one at a time, in order, and removes
 * what the element has played: in the page or in the Built-in player's Worker, whichever owns the
 * MediaSource.
 */

export interface FeederEvents {
  /** Fragment `n` is in; the buffer ends at `end` seconds, 0 while it holds no picture. */
  appended: (n: number, end: number) => void
  error: (message: string) => void
}

/**
 * A source buffer removes up to the next keyframe at or after the time it is given, or to its
 * end when none has come yet: a removal stops this much short of a keyframe's time to end there.
 */
export const BEFORE_KEY_S = 0.01

type Operation = { t: 'append', n: number, key: boolean, data: ArrayBuffer } | { t: 'remove', before: number }

export class SourceFeeder {
  private buffer?: SourceBuffer
  private queue: Array<Operation> = []
  private current?: Operation
  /** Where the newest keyframe starts, in seconds. */
  private lastKey?: number

  constructor(private readonly source: MediaSource, private readonly events: FeederEvents) {}

  /** Adds the source buffer. Fragments go one after another, whatever times they carry. */
  open(type: string): void {
    try {
      this.buffer = this.source.addSourceBuffer(type)
      this.buffer.mode = 'sequence'
    } catch (error) {
      this.events.error(error instanceof Error ? error.message : String(error))
      return
    }
    this.buffer.addEventListener('updateend', () => {
      const done = this.current
      this.current = undefined
      const buffered = this.buffer!.buffered
      if (done?.t === 'append') {
        // An init segment alone leaves nothing buffered.
        this.events.appended(done.n, buffered.length > 0 ? buffered.end(buffered.length - 1) : 0)
      }
      this.next()
    })
    this.buffer.addEventListener('error', () => this.events.error('The browser could not take the video.'))
    this.next()
  }

  append(n: number, key: boolean, data: ArrayBuffer): void {
    this.queue.push({ t: 'append', n, key, data })
    this.next()
  }

  /**
   * Removes what is buffered before `before` seconds, once the appends before it are in. Give the
   * start of a keyframe the element still needs, less `BEFORE_KEY_S`.
   */
  trim(before: number): void {
    if (before > 0) {
      this.queue.push({ t: 'remove', before })
      this.next()
    }
  }

  private next(): void {
    const buffer = this.buffer
    if (!buffer || buffer.updating || this.current || this.source.readyState !== 'open') {
      return
    }
    const operation = this.queue.shift()
    if (!operation) {
      return
    }
    this.current = operation
    const end = buffer.buffered.length > 0 ? buffer.buffered.end(buffer.buffered.length - 1) : 0
    try {
      if (operation.t === 'append') {
        if (operation.key) {
          this.lastKey = end
        }
        buffer.appendBuffer(operation.data)
      } else {
        buffer.remove(0, operation.before)
      }
    } catch (error) {
      this.current = undefined
      const from = buffer.buffered.length > 0 ? buffer.buffered.start(0) : 0
      if (operation.t === 'append' && error instanceof DOMException && error.name === 'QuotaExceededError' && this.lastKey !== undefined && this.lastKey > from) {
        // Full: let go of everything before the newest keyframe, then try this fragment again.
        this.queue.unshift({ t: 'remove', before: Math.max(this.lastKey - BEFORE_KEY_S, 0) }, operation)
        this.lastKey = undefined
        this.next()
        return
      }
      this.events.error(error instanceof Error ? error.message : String(error))
    }
  }
}
