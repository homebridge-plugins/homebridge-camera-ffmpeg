/**
 * Test Connection on Plugin Settings: one connection to the broker the draft names, made with the
 * URL and sign-in the plugin would use, which ends as soon as the broker has answered. No retry,
 * nothing subscribed, and nothing published but the test event a camera tab asks for. The answer
 * names the broker as host:port and never carries the password, not even inside an error message.
 */
import type { IClientOptions, MqttClient } from 'mqtt'

import type { MqttSettings } from '../../mqttConnection.js'
import type { MqttFailureKind, MqttTestAnswer, MqttTestBody } from '../protocol.js'

import { randomBytes } from 'node:crypto'

import { redactCredentials } from '../../logger.js'
import { mqttConnection, mqttHost } from '../../mqttConnection.js'

/** How long the broker gets to answer. */
export const MQTT_TEST_TIMEOUT_MS = 8000

export type MqttConnect = (url: string, options: IClientOptions) => MqttClient

/** The draft's MQTT settings, of the types the plugin takes; anything else is left out. */
export function mqttSettingsOf(body: unknown): MqttSettings {
  const given = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined
  const port = given.portmqtt
  return {
    mqtt: text(given.mqtt)?.trim(),
    portmqtt: (typeof port === 'number' && Number.isInteger(port)) || (typeof port === 'string' && /^\d+$/.test(port.trim())) ? port as number : undefined,
    tlsmqtt: given.tlsmqtt === true,
    usermqtt: text(given.usermqtt),
    passmqtt: text(given.passmqtt),
  } satisfies MqttSettings & MqttTestBody
}

const TLS_CODES = /^(?:ERR_SSL_|ERR_TLS_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_(?:GET|VERIFY)_)/

/** What went wrong, from the error the MQTT library or the network gave. */
export function mqttFailure(error: Error & { code?: unknown }): { kind: MqttFailureKind, message?: string } {
  const code = error.code
  if (code === 4 || code === 5 || code === 134 || code === 135) {
    return { kind: 'auth' }
  }
  if (code === 'ECONNREFUSED') {
    return { kind: 'refused' }
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') {
    return { kind: 'not-found' }
  }
  if (code === 'ETIMEDOUT' || error.message === 'connack timeout') {
    return { kind: 'timeout' }
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EHOSTDOWN') {
    return { kind: 'unreachable' }
  }
  if ((typeof code === 'string' && TLS_CODES.test(code)) || /certificate|before secure TLS connection|wrong version number|SSL routines/i.test(error.message)) {
    return { kind: 'tls', message: error.message }
  }
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    return { kind: 'closed' }
  }
  return { kind: 'other', message: error.message }
}

/** Hides the password, wherever the text may hold it. */
function masked(message: string, settings: MqttSettings): string {
  const text = redactCredentials(message)
  return settings.passmqtt ? text.split(settings.passmqtt).join('***') : text
}

/** One try, no reconnects, nothing kept on the broker. */
const ONE_SHOT: IClientOptions = { reconnectPeriod: 0, clean: true, keepalive: 0, resubscribe: false }

function clientId(): string {
  return `camera-ffmpeg-settings-${randomBytes(4).toString('hex')}`
}

export async function testMqtt(body: unknown, connect?: MqttConnect, timeoutMs = MQTT_TEST_TIMEOUT_MS): Promise<MqttTestAnswer> {
  return publishOnce(mqttSettingsOf(body), undefined, connect, timeoutMs)
}

/**
 * Connects once with the settings and ends as soon as the broker has answered. With a message, it
 * publishes that first, at QoS 1, so that the broker says it took it.
 */
export async function publishOnce(
  settings: MqttSettings,
  publish: { topic: string, message: string } | undefined,
  connect?: MqttConnect,
  timeoutMs = MQTT_TEST_TIMEOUT_MS,
): Promise<MqttTestAnswer> {
  if (!settings.mqtt) {
    return { ok: false, host: '', kind: 'no-broker' }
  }
  const host = mqttHost(settings)
  // MQTT sends a password only after a user name; the library drops the connection without a word.
  if (settings.passmqtt && !settings.usermqtt) {
    return { ok: false, host, kind: 'no-username' }
  }
  const { url, options } = mqttConnection(settings)
  // Loaded when a test asks for it, as the plugin does, not each time the settings page opens.
  const open = connect ?? (await import('mqtt')).default.connect
  return new Promise((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    // The library may report a bad option on the next tick: listen before that.
    const client = open(url, { ...options, ...ONE_SHOT, connectTimeout: timeoutMs, clientId: clientId() })
    const finish = (answer: MqttTestAnswer): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      clearTimeout(closeTimer)
      client.removeAllListeners()
      client.on('error', () => {})
      client.end(true)
      resolve(answer.ok || answer.message === undefined ? answer : { ...answer, message: masked(answer.message, settings) })
    }
    timer = setTimeout(finish, timeoutMs + 1000, { ok: false, host, kind: 'timeout' })
    client.on('connect', () => {
      if (!publish) {
        finish({ ok: true, host })
        return
      }
      client.publish(publish.topic, publish.message, { qos: 1 }, (error) => {
        finish(error ? { ok: false, host, ...mqttFailure(error) } : { ok: true, host })
      })
    })
    client.on('error', error => finish({ ok: false, host, ...mqttFailure(error) }))
    // The library may close the connection just before it says why: give the reason a moment.
    client.on('close', () => {
      closeTimer ??= setTimeout(finish, 200, { ok: false, host, kind: 'closed' })
    })
  })
}
