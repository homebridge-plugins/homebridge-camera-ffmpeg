/**
 * What the page and the Built-in player's Worker say to each other, where the browser lets a
 * Worker feed a media element (a `MediaSourceHandle`). The Worker owns the MediaSource; the page
 * owns the element.
 */

export type ToSourceWorker
  /** Make a MediaSource and send its handle; say when the element has opened it. */
  = | { t: 'open' }
  /** Add the source buffer for this MIME type, with its codec. */
    | { t: 'source', type: string }
  /** Append fragment `n`, after those before it; `key` when it starts with a keyframe. */
    | { t: 'append', n: number, key: boolean, data: ArrayBuffer }
  /** Remove what is buffered before this time, in seconds. */
    | { t: 'trim', before: number }
    | { t: 'close' }

export type FromSourceWorker
  = | { t: 'handle', handle: MediaSourceHandle }
    | { t: 'opened' }
  /** Fragment `n` is in, and the buffer now ends at `end` seconds. */
    | { t: 'appended', n: number, end: number }
    | { t: 'error', message: string }
