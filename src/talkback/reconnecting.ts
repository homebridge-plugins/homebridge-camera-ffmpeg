import type { Buffer } from 'node:buffer'
/**
 * A sink for cameras whose talk session is a connection of its own, with nothing to say on close:
 * the TP-Link protocols. When the camera drops the connection while the sink is open, it connects
 * again after a pause, as often as it takes; the audio meanwhile waits in the framer, which keeps
 * only the newest of it. A refused password stops the retries, since cameras lock an account out
 * after a few refusals.
 */
import type { Socket } from 'node:net'

import type { TalkbackCodec, TalkbackOptions, TalkbackSink } from './sink.js'

import { G711Framer, TALKBACK, TalkbackFailure } from './sink.js'

/** One connection that takes audio: its socket, and how one 20 ms frame goes onto it. */
export interface TalkConnection {
  socket: Socket
  send: (frame: Buffer) => void
}

export interface ReconnectingOptions extends TalkbackOptions {
  /** The pause before connecting again; 5 s by default. */
  retryMs?: number
}

function asFailure(error: unknown): TalkbackFailure {
  return error instanceof TalkbackFailure ? error : new TalkbackFailure('unreachable', 'Connecting to the camera failed.')
}

/**
 * Connects with `connect`, and resolves once the first connection takes audio. The first failure
 * rejects; later ones are retried.
 */
export async function openReconnecting(codec: TalkbackCodec, at: string, connect: () => Promise<TalkConnection>, options: ReconnectingOptions): Promise<TalkbackSink> {
  return new ReconnectingSink(codec, at, connect, options, await connect())
}

class ReconnectingSink implements TalkbackSink {
  readonly sampleRate = 8000
  private state: 'closed' | 'lost' | 'open' = 'open'
  private current?: TalkConnection
  private retry?: NodeJS.Timeout
  private closing?: Promise<void>
  private readonly framer = new G711Framer()

  constructor(readonly codec: TalkbackCodec, private readonly at: string, private readonly connect: () => Promise<TalkConnection>, private readonly options: ReconnectingOptions, first: TalkConnection) {
    this.attach(first)
  }

  write = (g711: Buffer): void => {
    if (this.state === 'open') {
      this.framer.push(g711)
      this.flush()
    }
  }

  close = (): Promise<void> => {
    this.closing ??= (async () => {
      this.state = 'closed'
      clearTimeout(this.retry)
      this.framer.clear()
      this.current?.socket.destroy()
      this.current = undefined
    })()
    return this.closing
  }

  private attach(connection: TalkConnection): void {
    this.current = connection
    connection.socket.on('drain', () => this.flush())
    connection.socket.on('close', () => this.dropped(connection))
    if (connection.socket.destroyed) {
      this.dropped(connection)
      return
    }
    this.flush()
  }

  private flush(): void {
    const connection = this.current
    if (!connection) {
      return
    }
    while (this.state === 'open' && !connection.socket.writableNeedDrain) {
      const frame = this.framer.take()
      if (!frame) {
        return
      }
      connection.send(frame)
    }
  }

  private report(failure: TalkbackFailure): void {
    try {
      this.options.onError?.(failure)
    } catch {}
  }

  private dropped(connection: TalkConnection): void {
    if (this.current !== connection || this.state !== 'open') {
      return
    }
    this.current = undefined
    const retryMs = this.options.retryMs ?? TALKBACK.retryMs
    this.report(new TalkbackFailure('unreachable', `The camera at ${this.at} dropped the talk connection; connecting again in ${retryMs / 1000} s.`))
    this.schedule()
  }

  private schedule(): void {
    this.retry = setTimeout(() => void this.reconnect(), this.options.retryMs ?? TALKBACK.retryMs)
  }

  private async reconnect(): Promise<void> {
    this.retry = undefined
    if (this.state !== 'open') {
      return
    }
    let connection: TalkConnection
    try {
      connection = await this.connect()
    } catch (error) {
      if (this.state !== 'open') {
        return
      }
      const failure = asFailure(error)
      if (failure.kind === 'auth') {
        this.state = 'lost'
        this.framer.clear()
        this.report(failure)
        return
      }
      this.options.debug?.(`Talking to ${this.at} again failed: ${failure.message}`)
      this.schedule()
      return
    }
    if (this.state !== 'open') {
      connection.socket.destroy()
      return
    }
    this.options.debug?.(`Talking to ${this.at} again`)
    this.attach(connection)
  }
}
