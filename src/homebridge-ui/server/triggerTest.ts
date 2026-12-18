/**
 * Send Test Motion, Ring Test Doorbell and Send to HomeKit. The settings page and the plugin are
 * separate processes, so the event goes the way other devices send one, as the saved config.json
 * sets it up: to the plugin's HTTP server on this computer, or to the MQTT broker on the camera's
 * topic. The page names only a camera and an event; the port, token, broker and topics come from
 * the saved file, and the HTTP request never leaves this computer. The token goes in a header, and
 * no answer carries it or the broker password.
 */
import type { MqttSettings } from '../../mqttConnection.js'
import type { TriggerKind, TriggerTestAnswer } from '../protocol.js'
import type { MqttConnect } from './mqttTest.js'

import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import http from 'node:http'

import { RE2JS } from 're2js'

import { redactCredentials } from '../../logger.js'
import { mqttHost } from '../../mqttConnection.js'
import { PLATFORM_NAME } from '../../settings.js'
import { publishOnce } from './mqttTest.js'

/** How long the plugin's HTTP server gets to answer. */
export const TRIGGER_HTTP_TIMEOUT_MS = 5000

/** Longer than any message the plugin answers with. */
const MAX_ANSWER_BYTES = 4096

type Saved = Record<string, unknown>

function isRecord(value: unknown): value is Saved {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** The camera and event the page asks for; anything else is not a request. */
export function triggerOf(body: unknown): { name: string, kind: TriggerKind } | undefined {
  if (!isRecord(body) || typeof body.name !== 'string' || body.name === '' || body.name.length > 256) {
    return undefined
  }
  return body.kind === 'motion' || body.kind === 'doorbell' ? { name: body.name, kind: body.kind } : undefined
}

/** The port the plugin listens on, as it reads porthttp; undefined when HTTP is off. */
export function savedPort(block: Saved): number | undefined {
  const port = block.porthttp
  const value = typeof port === 'number' ? port : typeof port === 'string' && /^\d+$/.test(port.trim()) ? Number(port) : Number.NaN
  return Number.isInteger(value) && value > 0 && value < 65_536 ? value : undefined
}

/**
 * The message to publish for the event, as the plugin would match it: the set message, else the
 * camera's name. With a pattern, which the plugin then matches instead, only a message it finds.
 */
export function mqttMessage(camera: Saved, kind: TriggerKind): { topic: string, message: string } | 'pattern-only' | undefined {
  const mqtt = isRecord(camera.mqtt) ? camera.mqtt : {}
  const topic = text(mqtt[`${kind}Topic`])
  if (!topic) {
    return undefined
  }
  const message = text(mqtt[`${kind}Message`]) ?? String(camera.name)
  const pattern = text(mqtt[`${kind}MessageRegExp`])
  if (pattern) {
    try {
      if (!RE2JS.compile(pattern).matcher(message).find()) {
        return 'pattern-only'
      }
    } catch {
      // The plugin matches the message itself when the pattern does not compile.
    }
  }
  return { topic, message }
}

export async function savedBlock(configPath: string | undefined): Promise<Saved | undefined> {
  if (!configPath) {
    return undefined
  }
  try {
    const config: unknown = JSON.parse(await readFile(configPath, 'utf8'))
    const platforms = isRecord(config) && Array.isArray(config.platforms) ? config.platforms : []
    const block: unknown = platforms.find(platform => isRecord(platform) && platform.platform === PLATFORM_NAME)
    return isRecord(block) ? block : undefined
  } catch {
    return undefined
  }
}

interface HttpReply {
  status?: number
  body?: string
  code?: string
}

/** One GET to the plugin on this computer: 127.0.0.1, or ::1 when nothing listens there. */
async function getLocal(port: number, path: string, token: string | undefined, timeoutMs: number): Promise<HttpReply> {
  const first = await getFrom('127.0.0.1', port, path, token, timeoutMs)
  return first.code === 'ECONNREFUSED' ? getFrom('::1', port, path, token, timeoutMs) : first
}

function getFrom(host: string, port: number, path: string, token: string | undefined, timeoutMs: number): Promise<HttpReply> {
  return new Promise((resolve) => {
    const request = http.request({
      host,
      family: host.includes(':') ? 6 : 4,
      port,
      path,
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      timeout: timeoutMs,
    }, (response) => {
      const chunks: Array<Buffer> = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size <= MAX_ANSWER_BYTES) {
          chunks.push(chunk)
        }
      })
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
      response.on('error', () => resolve({ status: response.statusCode }))
    })
    request.on('timeout', () => request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })))
    request.on('error', (error: Error & { code?: string }) => resolve({ code: error.code ?? 'EOTHER' }))
    request.end()
  })
}

/** The plugin's message from its JSON answer, without anything that looks like a credential. */
function pluginMessage(body: string | undefined): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body ?? '')
    return isRecord(parsed) && typeof parsed.message === 'string' ? redactCredentials(parsed.message).slice(0, 300) : undefined
  } catch {
    return undefined
  }
}

export interface TriggerTestOptions {
  configPath: () => string | undefined
  connect?: MqttConnect
  httpTimeoutMs?: number
  mqttTimeoutMs?: number
}

export async function testTrigger(body: unknown, options: TriggerTestOptions): Promise<TriggerTestAnswer> {
  const trigger = triggerOf(body)
  const block = trigger && await savedBlock(options.configPath())
  const cameras = block && Array.isArray(block.cameras) ? block.cameras : []
  const camera: unknown = trigger && cameras.find(candidate => isRecord(candidate) && candidate.name === trigger.name)
  if (!trigger || !block || !isRecord(camera)) {
    return { ok: false, kind: 'no-camera' }
  }

  const port = savedPort(block)
  if (port !== undefined) {
    const path = `/${trigger.kind}?${encodeURIComponent(trigger.name)}`
    const reply = await getLocal(port, path, text(block.tokenhttp), options.httpTimeoutMs ?? TRIGGER_HTTP_TIMEOUT_MS)
    if (reply.code === 'ECONNREFUSED') {
      return { ok: false, kind: 'not-running', port }
    }
    if (reply.code === 'ETIMEDOUT') {
      return { ok: false, kind: 'timeout', port }
    }
    if (reply.status === undefined) {
      return { ok: false, kind: 'other', port, message: reply.code }
    }
    const message = pluginMessage(reply.body)
    if (reply.status === 200) {
      return { ok: true, via: 'http', message: message ?? '' }
    }
    if (reply.status === 401) {
      return { ok: false, kind: 'token', port }
    }
    if (reply.status === 403) {
      return { ok: false, kind: 'forbidden', port }
    }
    return message ? { ok: false, kind: 'plugin', port, message } : { ok: false, kind: 'other', port, message: `HTTP ${reply.status}` }
  }

  const broker = text(block.mqtt)
  const publish = broker ? mqttMessage(camera, trigger.kind) : undefined
  if (publish === 'pattern-only') {
    return { ok: false, kind: 'pattern-only' }
  }
  if (!broker || !publish) {
    return { ok: false, kind: 'no-channel' }
  }
  const settings: MqttSettings = { mqtt: broker, portmqtt: block.portmqtt as number | undefined, tlsmqtt: block.tlsmqtt === true, usermqtt: text(block.usermqtt), passmqtt: text(block.passmqtt) }
  const sent = await publishOnce(settings, publish, options.connect, options.mqttTimeoutMs)
  return sent.ok ? { ok: true, via: 'mqtt', host: mqttHost(settings), topic: publish.topic } : { ok: false, kind: 'mqtt', mqtt: sent }
}
