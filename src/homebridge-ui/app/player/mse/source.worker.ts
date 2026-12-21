/**
 * The Built-in player's Worker, where the browser lets one feed a media element: it owns the
 * MediaSource and appends the fragments, so that appending never holds up the page.
 */
import type { FromSourceWorker, ToSourceWorker } from './protocol.js'

import { SourceFeeder } from './feeder.js'

// The Worker's global scope; the DOM library this project compiles with does not describe it.
declare const self: {
  postMessage: (message: FromSourceWorker, transfer?: Array<Transferable>) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<ToSourceWorker>) => void) => void
  close: () => void
}

let source: MediaSource | undefined
let feeder: SourceFeeder | undefined

function post(message: FromSourceWorker, transfer: Array<Transferable> = []): void {
  self.postMessage(message, transfer)
}

self.addEventListener('message', (event) => {
  const message = event.data
  switch (message.t) {
    case 'open': {
      const opening = new MediaSource()
      source = opening
      opening.addEventListener('sourceopen', () => post({ t: 'opened' }), { once: true })
      feeder = new SourceFeeder(opening, {
        appended: (n, end) => post({ t: 'appended', n, end }),
        error: error => post({ t: 'error', message: error }),
      })
      // A Worker's MediaSource has a handle the page can give its element.
      const handle = (opening as unknown as { handle: MediaSourceHandle }).handle
      post({ t: 'handle', handle }, [handle])
      break
    }
    case 'source':
      feeder?.open(message.type)
      break
    case 'append':
      feeder?.append(message.n, message.key, message.data)
      break
    case 'trim':
      feeder?.trim(message.before)
      break
    case 'close':
      if (source?.readyState === 'open') {
        try {
          source.endOfStream()
        } catch {}
      }
      self.close()
      break
  }
})
