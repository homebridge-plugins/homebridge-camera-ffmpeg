/**
 * Appends fragments to a MediaSource's one source buffer, one at a time, in order: in the page or
 * in the Built-in player's Worker, whichever owns the MediaSource.
 */

export interface FeederEvents {
  /** Fragment `n` is in; the buffer ends at `end` seconds, 0 while it holds no picture. */
  appended: (n: number, end: number) => void
  error: (message: string) => void
}

export class SourceFeeder {
  private buffer?: SourceBuffer
  private queue: Array<{ n: number, data: ArrayBuffer }> = []
  private appending?: number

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
      const n = this.appending
      this.appending = undefined
      if (n !== undefined) {
        // An init segment alone leaves nothing buffered.
        const buffered = this.buffer!.buffered
        this.events.appended(n, buffered.length > 0 ? buffered.end(buffered.length - 1) : 0)
      }
      this.next()
    })
    this.buffer.addEventListener('error', () => this.events.error('The browser could not take the video.'))
    this.next()
  }

  append(n: number, data: ArrayBuffer): void {
    this.queue.push({ n, data })
    this.next()
  }

  private next(): void {
    const buffer = this.buffer
    if (!buffer || buffer.updating || this.source.readyState !== 'open') {
      return
    }
    const fragment = this.queue.shift()
    if (!fragment) {
      return
    }
    this.appending = fragment.n
    try {
      buffer.appendBuffer(fragment.data)
    } catch (error) {
      this.appending = undefined
      this.events.error(error instanceof Error ? error.message : String(error))
    }
  }
}
