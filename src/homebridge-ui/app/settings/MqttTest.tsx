import type { JSX } from 'preact'

import type { MqttTestAnswer, MqttTestBody } from '../../protocol.js'
import type { Host } from '../host.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { MQTT_TEST_PATH } from '../../protocol.js'
import { Icon } from '../icons.js'
import { settingsText as t } from '../strings.js'

type Shown
  = | { state: 'testing', host: string }
    | { state: 'answered', answer: MqttTestAnswer }
    | { state: 'no-server' }

/** What the page says about one answer. */
export function mqttResultText(answer: MqttTestAnswer): string {
  return answer.ok ? t.mqttResult.ok(answer.host) : t.mqttResult[answer.kind](answer.host, answer.message)
}

/**
 * TEST CONNECTION: one connection to the broker with the draft's settings, made by the settings
 * page's server as the plugin would make it. A changed setting clears the last result.
 */
export function MqttTest({ host, settings, disabled }: { host: Host, settings: MqttTestBody, disabled: boolean }): JSX.Element {
  const [shown, setShown] = useState<Shown>()
  const asked = useRef(0)
  const key = JSON.stringify(settings)
  useEffect(() => {
    asked.current++
    setShown(undefined)
  }, [key])
  const test = (): void => {
    const ask = ++asked.current
    setShown({ state: 'testing', host: `${settings.mqtt ?? ''}:${settings.portmqtt ?? 1883}` })
    host.request<MqttTestAnswer>(MQTT_TEST_PATH, settings).then((answer) => {
      if (ask === asked.current) {
        setShown({ state: 'answered', answer })
      }
    }, () => {
      if (ask === asked.current) {
        setShown({ state: 'no-server' })
      }
    })
  }
  return (
    <div class="cf-test-action">
      <div class="cf-test-action-row">
        <button type="button" class="btn btn-control cf-button" disabled={disabled || shown?.state === 'testing'} onClick={test}>
          {t.testConnection}
        </button>
        <span class="cf-row-hint">{t.testConnectionHint}</span>
      </div>
      {shown && <TestResult shown={shown} />}
    </div>
  )
}

function TestResult({ shown }: { shown: Shown }): JSX.Element {
  if (shown.state === 'testing') {
    return <div class="cf-test-result cf-muted" role="status">{t.mqttTesting(shown.host)}</div>
  }
  const ok = shown.state === 'answered' && shown.answer.ok
  const message = shown.state === 'answered' ? mqttResultText(shown.answer) : t.noServer
  return (
    <div class={ok ? 'cf-test-result cf-test-ok' : 'cf-test-result cf-test-failed'} role="status">
      <Icon name={ok ? 'check' : 'error'} />
      <span>{message}</span>
    </div>
  )
}
