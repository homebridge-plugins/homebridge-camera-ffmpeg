/**
 * Appends fragments to a MediaSource's one source buffer, one at a time, in order: in the page or
 * in the Built-in player's Worker, whichever owns the MediaSource.
 */

export interface FeederEvents {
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
      if (n !== undefined && this.buffer!.buffered.length > 0) {
        this.events.appended(n, this.buffer!.buffered.end(this.buffer!.buffered.length - 1))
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
