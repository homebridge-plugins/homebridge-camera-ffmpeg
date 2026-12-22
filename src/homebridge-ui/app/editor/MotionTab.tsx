import type { JSX } from 'preact'

import type { Control } from '../../../config/controls.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { Place } from './rows.js'

import { useId, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, isLinked, MQTT_KEYS, valueIn } from '../../../config/controls.js'
import { originalAt } from '../../../config/patch.js'
import { copyText } from '../clipboard.js'
import { EventsView } from '../events/EventsView.js'
import { OnvifTrigger } from '../events/OnvifTrigger.js'
import { Icon } from '../icons.js'
import { editorText, onvifEventsText, motionTabText as t } from '../strings.js'
import { Collapsible, decimal, GoTo, isHeld, letGo, SettingRow, SwitchRow, TextField, wholeNumber } from './rows.js'
import { triggerReadiness, TriggerTest } from './TriggerTest.js'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'

/** The URLs the plugin's HTTP server answers for a camera; undefined while the server is off. */
export function automationUrls(block: unknown, name: string, host: string): { motion: string, doorbell: string, token?: string } | undefined {
  const port = valueIn(block, ['porthttp'])
  if (port === undefined || port === '' || port === 0) {
    return undefined
  }
  const address = valueIn(block, ['localhttp']) === true ? 'localhost' : host.includes(':') ? `[${host}]` : host
  const token = valueIn(block, ['tokenhttp'])
  const url = (path: string): string => `http://${address}:${String(port)}/${path}?${encodeURIComponent(name)}`
  return { motion: url('motion'), doorbell: url('doorbell'), ...(typeof token === 'string' && token !== '' ? { token } : {}) }
}

function UrlLine({ url, token, what }: { url: string, token?: string, what: string }): JSX.Element {
  const [copied, setCopied] = useState<boolean>()
  const full = token ? `${url}&token=${encodeURIComponent(token)}` : url
  return (
    <div class="cf-url-line">
      <code class="cf-mono">{token ? `${url}&token=${MASK}` : url}</code>
      <button type="button" class="cf-icon-button" aria-label={t.copyUrl(what)} title={t.copyUrl(what)} onClick={() => void copyText(full).then(setCopied)}>
        <Icon name={copied ? 'check' : 'copy'} />
      </button>
      <span class="visually-hidden" role="status">{copied === undefined ? '' : copied ? editorText.copied : editorText.copyFailed}</span>
    </div>
  )
}

/** The Motion & Doorbell tab: the sensors, what triggers them, and how motion ends. */
export function MotionTab({ store, host, index, onGo }: { store: Store, host: Host, index: number, onGo: (place: Place) => void }): JSX.Element {
  const id = useId()
  const [choosing, setChoosing] = useState(false)
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const block = draft.blocks[0]
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const flag = (key: 'motion.motion' | 'motion.doorbell' | 'motion.analysis' | 'motion.switches' | 'motion.motionDoorbell'): { checked: boolean, disabled: boolean, onChange: (value: boolean) => void } => ({
    checked: CONTROLS[key].read(camera),
    disabled: !CONTROLS[key].usable(camera),
    onChange: value => edit(CONTROLS[key], value),
  })
  const motion = CONTROLS['motion.motion'].read(camera)
  const doorbell = CONTROLS['motion.doorbell'].read(camera)
  const mqttOn = Object.values(MQTT_KEYS).flat().some(key => valueIn(camera, ['mqtt', key]) !== undefined)
  const broker = valueIn(block, ['mqtt'])
  const urls = automationUrls(block, typeof camera.name === 'string' ? camera.name : '', globalThis.location?.hostname || 'localhost')
  const hasSmall = valueIn(camera, ['videoConfig', 'subSource']) !== undefined
  const analysis = CONTROLS['motion.analysis'].read(camera)
  const timeout = CONTROLS['motion.timeout']
  const never = timeout.read(camera) === 0
  const mqttField = (key: string, group: string, label: string, mono = true): JSX.Element => {
    const control = CONTROLS[`motion.mqtt.${key}` as keyof typeof CONTROLS] as Control<string>
    return (
      <div class="cf-field cf-span-2" key={key}>
        <label for={`${id}-${key}`}>{label}</label>
        <TextField
          store={store}
          index={index}
          field={`motion.mqtt.${key}`}
          label={t.mqttLabel(group, label)}
          value={control.read(camera)}
          format={text => text}
          parse={text => ({ value: text })}
          write={text => edit(control, text)}
          options={{ id: `${id}-${key}`, mono, disabled: !control.usable(camera), label: t.mqttLabel(group, label) }}
        />
      </div>
    )
  }

  if (choosing) {
    return <EventsView store={store} host={host} index={index} onDone={() => setChoosing(false)} />
  }
  const linked = isLinked(camera)
  const onvifOn = linked && CONTROLS['motion.onvif.events'].read(camera)
  const switches = CONTROLS['motion.switches'].read(camera)
  const motionDoorbell = CONTROLS['motion.motionDoorbell'].read(camera)
  const noBroker = broker === undefined || broker === ''
  // On is only for a trigger that does something: one that has a sensor, and what it needs itself.
  const state = (on: boolean, sensor = motion || doorbell, ready = true): { on: boolean, label: string } =>
    ({ on: on && sensor && ready, label: !on ? t.off : !sensor ? t.needsSensor : ready ? t.on : onvifEventsText.needsSetup })

  return (
    <div class="cf-rows">
      <div class="cf-sensors">
        <SwitchRow
          label={t.motion}
          {...flag('motion.motion')}
          onChange={(on) => {
            letGo(store, index, 'motion.onvif.hold')
            edit(CONTROLS['motion.motion'], on)
          }}
        />
        <SwitchRow label={t.doorbell} {...flag('motion.doorbell')} />
      </div>
      <h6 class="cf-group-title">{t.triggers}</h6>
      {!motion && !doorbell && <div class="cf-info-line" role="status">{t.triggersNeedSensor}</div>}
      <Collapsible title={onvifEventsText.title} open={onvifOn} state={linked ? state(onvifOn) : { on: false, label: onvifEventsText.needsSetup }}>
        <OnvifTrigger store={store} host={host} index={index} onChoose={() => setChoosing(true)} onGo={onGo} />
      </Collapsible>
      <Collapsible title={t.mqtt} state={state(mqttOn, undefined, !noBroker)}>
        {noBroker && (
          <div class="cf-missing">
            <div class="cf-info-line cf-warning-line">{t.noBroker}</div>
            <GoTo place="settings" onGo={onGo} />
          </div>
        )}
        {(['motion', 'reset', 'doorbell'] as const).map((group) => {
          const [topic, message, pattern] = MQTT_KEYS[group]
          const name = t.mqttGroups[group]
          return (
            <fieldset class="cf-mqtt-group" key={group}>
              <legend>{name}</legend>
              <div class="cf-fields">
                {mqttField(topic, name, t.topic)}
                {mqttField(message, name, t.message, false)}
                {mqttField(pattern, name, t.pattern)}
              </div>
            </fieldset>
          )
        })}
        <div class="cf-row-hint">{t.mqttHint}</div>
      </Collapsible>
      <Collapsible title={t.http} state={state(urls !== undefined)}>
        {urls
          ? (
              <>
                <div class="cf-row-hint">{t.httpHint}</div>
                <UrlLine url={urls.motion} token={urls.token} what={t.motion} />
                <UrlLine url={urls.doorbell} token={urls.token} what={t.doorbell} />
                {urls.token && <div class="cf-row-hint">{t.httpToken}</div>}
              </>
            )
          : (
              <div class="cf-missing">
                <div class="cf-row-hint">{t.httpOff}</div>
                <GoTo place="settings" onGo={onGo} />
              </div>
            )}
      </Collapsible>
      <Collapsible title={t.analysis} held={isHeld(store, index, 'motion.sensitivity')} state={state(analysis, motion, hasSmall)}>
        <SwitchRow
          label={t.analysisSwitch}
          hint={!hasSmall ? t.analysisNeedsSmall : !motion ? t.analysisNeedsMotion : t.analysisHint}
          {...flag('motion.analysis')}
          onChange={(on) => {
            letGo(store, index, 'motion.sensitivity')
            edit(CONTROLS['motion.analysis'], on)
          }}
          disabled={!CONTROLS['motion.analysis'].usable(camera) || (!analysis && (!hasSmall || !motion))}
        >
          <SettingRow label={t.sensitivity} hint={t.sensitivityHint} htmlFor={`${id}-sensitivity`}>
            <TextField
              store={store}
              index={index}
              field="motion.sensitivity"
              label={t.sensitivity}
              value={CONTROLS['motion.sensitivity'].read(camera)}
              format={value => value === undefined ? '' : String(value)}
              parse={text => decimal(text, 0.01, 0.1, t.sensitivityProblem)}
              write={value => edit(CONTROLS['motion.sensitivity'], value)}
              options={{ id: `${id}-sensitivity`, numeric: true, short: true, placeholder: '0.03', disabled: !CONTROLS['motion.sensitivity'].usable(camera) }}
            />
          </SettingRow>
        </SwitchRow>
        {!hasSmall && <GoTo place="camera" onGo={onGo} />}
      </Collapsible>
      <Collapsible title={t.switches} state={state(switches)}>
        <SwitchRow label={t.switchesSwitch} hint={t.switchesHint} {...flag('motion.switches')} />
      </Collapsible>
      <hr class="cf-divider" />
      <SettingRow label={t.clearAfter} hint={onvifOn ? `${t.clearAfterHint} ${onvifEventsText.clearAfterNote}` : t.clearAfterHint} htmlFor={`${id}-timeout`}>
        <div class="cf-inline-fields">
          {!never && (
            <TextField
              store={store}
              index={index}
              field="motion.timeout"
              label={t.clearAfter}
              value={timeout.read(camera)}
              format={value => value === undefined ? '' : String(value)}
              parse={text => wholeNumber(text, 1, 86_400, t.timeoutProblem)}
              write={value => edit(timeout, value)}
              options={{ id: `${id}-timeout`, numeric: true, short: true, placeholder: '1', disabled: !timeout.usable(camera) }}
            />
          )}
          {!never && <span class="cf-muted">{t.seconds}</span>}
          <div class="form-check cf-check">
            <input
              class="form-check-input"
              type="checkbox"
              id={`${id}-never`}
              checked={never}
              disabled={!timeout.usable(camera)}
              onChange={(event) => {
                letGo(store, index, 'motion.timeout')
                if (event.currentTarget.checked) {
                  store.remember(index, 'motion.timeout', { seconds: timeout.read(camera) })
                  edit(timeout, 0)
                  return
                }
                const original = originalAt(store.draft.value, ['cameras', index])
                const loaded = original === undefined ? undefined : timeout.read(original as Record<string, unknown>)
                const before = store.remembered(index, 'motion.timeout') as { seconds?: number } | undefined
                edit(timeout, before ? before.seconds : loaded || undefined)
              }}
            />
            <label class="form-check-label" for={`${id}-never`}>{t.never}</label>
          </div>
        </div>
      </SettingRow>
      {motion && (
        <SwitchRow
          label={t.motionDoorbell}
          hint={doorbell ? t.motionDoorbellHint : t.motionDoorbellNeedsDoorbell}
          {...flag('motion.motionDoorbell')}
          disabled={!CONTROLS['motion.motionDoorbell'].usable(camera) || (!motionDoorbell && !doorbell)}
        />
      )}
      <TriggerTest host={host} readiness={triggerReadiness(store.draft.value, index)} />
      <Collapsible title={t.more}>
        <SettingRow label={t.streamTopic} hint={t.streamTopicHint} htmlFor={`${id}-streamTopic`}>
          <TextField
            store={store}
            index={index}
            field="motion.mqtt.streamTopic"
            label={t.streamTopic}
            value={CONTROLS['motion.mqtt.streamTopic'].read(camera)}
            format={text => text}
            parse={text => ({ value: text })}
            write={text => edit(CONTROLS['motion.mqtt.streamTopic'], text)}
            options={{ id: `${id}-streamTopic`, mono: true }}
          />
        </SettingRow>
      </Collapsible>
    </div>
  )
}
