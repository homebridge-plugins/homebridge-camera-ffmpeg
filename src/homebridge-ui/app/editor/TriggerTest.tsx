import type { JSX } from 'preact'

import type { ConfigDraft } from '../../../config/patch.js'
import type { TriggerKind, TriggerTestAnswer } from '../../protocol.js'
import type { Host } from '../host.js'

import { useRef, useState } from 'preact/hooks'

import { valueIn } from '../../../config/controls.js'
import { cameraList, originalAt } from '../../../config/patch.js'
import { TRIGGER_TEST_PATH } from '../../protocol.js'
import { Icon } from '../icons.js'
import { mqttResultText } from '../settings/MqttTest.js'
import { settingsText, triggerText as t } from '../strings.js'

type Shown
  = | { state: 'sending' }
    | { state: 'answered', answer: TriggerTestAnswer }
    | { state: 'no-server' }

/** Whether the saved config sets this up: the test reaches the plugin as it was saved and started. */
export interface TriggerReadiness {
  /** The camera as saved, by its saved name; undefined when it is new or renamed. */
  name?: string
  /** Why no event can go at all. */
  blocked?: string
  /** Why this event cannot go. */
  motion?: string
  doorbell?: string
}

export function triggerReadiness(draft: ConfigDraft, index: number): TriggerReadiness {
  const saved = originalAt(draft, ['cameras', index])
  const name = valueIn(saved, ['name'])
  const draftName = valueIn(cameraList(draft)[index], ['name'])
  if (typeof name !== 'string' || name === '' || name !== draftName) {
    return { blocked: t.saveFirst }
  }
  const block = originalAt(draft, [])
  const http = Boolean(valueIn(block, ['porthttp']))
  const broker = typeof valueIn(block, ['mqtt']) === 'string' && valueIn(block, ['mqtt']) !== ''
  const topic = (kind: TriggerKind): boolean => broker && Boolean(valueIn(saved, ['mqtt', `${kind}Topic`]))
  if (!http && !topic('motion') && !topic('doorbell')) {
    return { name, blocked: t.noChannel }
  }
  const why = (kind: TriggerKind): string | undefined =>
    valueIn(saved, [kind]) !== true ? (kind === 'motion' ? t.motionOff : t.doorbellOff) : !http && !topic(kind) ? t.noChannel : undefined
  return { name, motion: why('motion'), doorbell: why('doorbell') }
}

export function triggerResultText(answer: TriggerTestAnswer): string {
  if (answer.ok) {
    return answer.via === 'http' ? t.sentHttp(answer.message) : t.sentMqtt(answer.host, answer.topic)
  }
  if (answer.kind === 'mqtt') {
    return mqttResultText(answer.mqtt)
  }
  return t.failed[answer.kind](answer.port, answer.message)
}

/** Sends one event at a time, and keeps what the last one of each kind answered. */
export function useTriggerTest(host: Host, readiness: TriggerReadiness): {
  shown: Partial<Record<TriggerKind, Shown>>
  send: (kind: TriggerKind) => void
} {
  const [shown, setShown] = useState<Partial<Record<TriggerKind, Shown>>>({})
  const asked = useRef<Partial<Record<TriggerKind, number>>>({})
  const send = (kind: TriggerKind): void => {
    const name = readiness.name
    if (name === undefined) {
      return
    }
    const ask = (asked.current[kind] ?? 0) + 1
    asked.current[kind] = ask
    const show = (next: Shown): void => {
      if (asked.current[kind] === ask) {
        setShown(all => ({ ...all, [kind]: next }))
      }
    }
    show({ state: 'sending' })
    host.request<TriggerTestAnswer>(TRIGGER_TEST_PATH, { name, kind }).then(answer => show({ state: 'answered', answer }), () => show({ state: 'no-server' }))
  }
  return { shown, send }
}

export function TriggerResult({ shown }: { shown?: Shown }): JSX.Element | null {
  if (!shown) {
    return null
  }
  if (shown.state === 'sending') {
    return <div class="cf-test-result cf-muted" role="status">{t.sending}</div>
  }
  const ok = shown.state === 'answered' && shown.answer.ok
  return (
    <div class={ok ? 'cf-test-result cf-test-ok' : 'cf-test-result cf-test-failed'} role="status">
      <Icon name={ok ? 'check' : 'error'} />
      <span>{shown.state === 'answered' ? triggerResultText(shown.answer) : settingsText.noServer}</span>
    </div>
  )
}

/** SEND TEST MOTION and RING TEST DOORBELL, for the Motion & Doorbell tab. */
export function TriggerTest({ host, readiness }: { host: Host, readiness: TriggerReadiness }): JSX.Element {
  const { shown, send } = useTriggerTest(host, readiness)
  const kinds: Array<TriggerKind> = ['motion', 'doorbell']
  const reason = readiness.blocked ?? (readiness.motion && readiness.doorbell ? readiness.motion : undefined)
  return (
    <div class="cf-test-action">
      <div class="cf-test-action-row">
        {kinds.map(kind => (
          <button
            key={kind}
            type="button"
            class="btn btn-control cf-button"
            disabled={readiness.blocked !== undefined || readiness[kind] !== undefined || shown[kind]?.state === 'sending'}
            title={readiness.blocked ?? readiness[kind]}
            onClick={() => send(kind)}
          >
            {t[kind]}
          </button>
        ))}
      </div>
      <div class="cf-row-hint">{reason ?? t.hint}</div>
      {kinds.map(kind => <TriggerResult key={kind} shown={shown[kind]} />)}
    </div>
  )
}
