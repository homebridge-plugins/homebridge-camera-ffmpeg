// A small MQTT 3.1.1 broker on 127.0.0.1 for the tests: it signs clients in, keeps what was
// published, and passes each message on to the clients subscribed to its exact topic.
import type { Buffer } from 'node:buffer'
import type { Socket } from 'node:net'

import { createServer } from 'node:net'

import mqttPacket from 'mqtt-packet'

export interface TestBroker {
  port: number
  /** What clients published, in order. */
  published: Array<{ topic: string, payload: string, qos: number }>
  /** The user names clients signed in with; passwords are not kept. */
  signedIn: Array<string | undefined>
  close: () => Promise<void>
}

export async function startBroker(options: { username?: string, password?: string } = {}): Promise<TestBroker> {
  const sockets = new Set<Socket>()
  const subscribers = new Map<string, Set<Socket>>()
  const published: TestBroker['published'] = []
  const signedIn: TestBroker['signedIn'] = []
  const send = (socket: Socket, packet: Record<string, unknown>): void => {
    socket.write(mqttPacket.generate(packet as unknown as mqttPacket.Packet))
  }
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => {
      sockets.delete(socket)
      subscribers.forEach(set => set.delete(socket))
    })
    socket.on('error', () => {})
    const parser = mqttPacket.parser({ protocolVersion: 4 })
    parser.on('error', () => socket.destroy())
    parser.on('packet', (packet: mqttPacket.Packet) => {
      switch (packet.cmd) {
        case 'connect': {
          const password = packet.password === undefined ? undefined : String(packet.password)
          const allowed = options.username === undefined || (packet.username === options.username && password === options.password)
          send(socket, { cmd: 'connack', returnCode: allowed ? 0 : 4, sessionPresent: false })
          if (allowed) {
            signedIn.push(packet.username)
          } else {
            socket.end()
          }
          break
        }
        case 'subscribe':
          for (const { topic } of packet.subscriptions) {
            subscribers.set(topic, (subscribers.get(topic) ?? new Set()).add(socket))
          }
          send(socket, { cmd: 'suback', messageId: packet.messageId, granted: packet.subscriptions.map(() => 0) })
          break
        case 'publish':
          published.push({ topic: packet.topic, payload: String(packet.payload), qos: packet.qos })
          if (packet.qos === 1) {
            send(socket, { cmd: 'puback', messageId: packet.messageId })
          }
          for (const subscriber of subscribers.get(packet.topic) ?? []) {
            send(subscriber, { cmd: 'publish', topic: packet.topic, payload: packet.payload, qos: 0, retain: false, dup: false })
          }
          break
        case 'pingreq':
          send(socket, { cmd: 'pingresp' })
          break
        case 'disconnect':
          socket.end()
          break
        default:
          break
      }
    })
    socket.on('data', (data: Buffer) => parser.parse(data))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    published,
    signedIn,
    close: () => new Promise<void>((resolve) => {
      sockets.forEach(socket => socket.destroy())
      server.close(() => resolve())
    }),
  }
}

/** A port on 127.0.0.1 that nothing listens on: it was free a moment ago. */
export async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>(resolve => server.close(() => resolve()))
  return typeof address === 'object' && address ? address.port : 0
}

/** A listener on 127.0.0.1 that takes connections and never answers. */
export async function silentListener(): Promise<{ port: number, close: () => Promise<void> }> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    close: () => new Promise<void>((resolve) => {
      sockets.forEach(socket => socket.destroy())
      server.close(() => resolve())
    }),
  }
}
