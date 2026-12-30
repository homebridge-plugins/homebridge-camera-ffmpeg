/**
 * Watches the camera's answers as the `onvif` package reads them, for two things it leaves open
 * (1.1.1), as it sees an answer only through `data` and `end`:
 *
 * - An answer that is cut off, because the camera restarted, the line broke, or its time ran out
 *   after the first bytes, has no `end`. The package then never says how the request went, and
 *   whoever waits for it waits for good: the plugin would hear no more motion from that camera.
 * - An answer of nothing but `&`: the package looks for the `;` of each one through all of the
 *   text that follows, which keeps the process busy for seconds to minutes. Nothing else runs in
 *   Homebridge meanwhile.
 *
 * Both end the request with an error, which the package passes on like that of a broken line.
 */
import type { Buffer } from 'node:buffer'
import type { Agent, ClientRequest, IncomingMessage } from 'node:http'

/** The error code of an answer that is not read, as no device writes such XML. */
export const UNREADABLE_ANSWER = 'EUNREADABLE'

/** The longest entity, such as &#x1F600;, with its `&` and `;`. */
const ENTITY_LENGTH = 12
/** The `&` that may stand alone in one answer. Some cameras leave them in their web addresses. */
const MOST_LOOSE = 1000

const AMPERSAND = 0x26
const SEMICOLON = 0x3B

/** How many `&` of a chunk begin no entity. One whose entity ends in the next chunk counts too: there are few. */
function looseAmpersands(chunk: Buffer, most: number): number {
  let loose = 0
  for (let at = chunk.indexOf(AMPERSAND); at !== -1 && loose <= most; at = chunk.indexOf(AMPERSAND, at + 1)) {
    if (!chunk.subarray(at + 1, at + ENTITY_LENGTH).includes(SEMICOLON)) {
      loose += 1
    }
  }
  return loose
}

function watchAnswer(request: ClientRequest): void {
  let timedOut = false
  request.prependOnceListener('timeout', () => (timedOut = true))
  request.prependOnceListener('response', (response: IncomingMessage) => {
    const fail = (message: string, code: string): void => {
      // The package listens for as long as the request lives, and takes the first error only.
      if (request.listenerCount('error') > 0) {
        request.emit('error', Object.assign(new Error(message), { code }))
      }
    }
    let loose = 0
    response.on('data', (chunk: Buffer) => {
      if (loose > MOST_LOOSE) {
        return
      }
      loose += looseAmpersands(chunk, MOST_LOOSE - loose)
      if (loose > MOST_LOOSE) {
        fail('The answer is not XML a device writes.', UNREADABLE_ANSWER)
        response.destroy()
      }
    })
    response.once('close', () => {
      if (!response.complete) {
        fail('The answer was cut off.', timedOut ? 'ETIMEDOUT' : 'ECONNRESET')
      }
    })
  })
}

/** Watches the answers to every request an agent of node:http or node:https sends from now on. */
export function guardAnswers(agent: Agent): void {
  // Each request passes here once, before it is sent; the types leave it out.
  const sending = agent as unknown as { addRequest: (request: ClientRequest, ...rest: Array<unknown>) => void }
  const addRequest = sending.addRequest
  sending.addRequest = function (request, ...rest) {
    watchAnswer(request)
    addRequest.call(this, request, ...rest)
  }
}
