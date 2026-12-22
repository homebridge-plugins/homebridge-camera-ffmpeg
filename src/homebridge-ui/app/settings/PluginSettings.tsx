import type { ComponentChildren, JSX } from 'preact'

import type { Control, PluginControlId } from '../../../config/controls.js'
import type { MqttTestBody } from '../../protocol.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { TabId } from '../strings.js'

import { useId, useRef } from 'preact/hooks'

import { blockOf, childBridgeUnnamed, PLUGIN_CONTROLS, valueIn } from '../../../config/controls.js'
import { cameraList, NEW_BLOCK } from '../../../config/patch.js'
import { ChipBar } from '../editor/ChipBar.js'
import { Collapsible, SettingRow, SwitchRow, TextField, wholeNumber } from '../editor/rows.js'
import { Icon } from '../icons.js'
import { Logo } from '../logo.js'
import { pendingKey, PLUGIN_SETTINGS } from '../store.js'
import { shareText, settingsText as t } from '../strings.js'
import { useTitleFocus } from '../titleFocus.js'
import { UnsavedBanner } from '../UnsavedBanner.js'
import { FfmpegInfo } from './FfmpegInfo.js'
import { MqttTest } from './MqttTest.js'
import { Share } from './Share.js'

/**
 * A token for Events over HTTP: 128 random bits as hex. `getRandomValues` works on plain HTTP,
 * where most people open the Homebridge UI; `randomUUID` and `subtle` do not.
 */
export function newToken(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function port(text: string): ReturnType<typeof wholeNumber> {
  return text.trim() === '' ? { problem: t.portProblem } : wholeNumber(text, 1, 65_535, t.portProblem)
}

function Section({ title, children }: { title: string, children: ComponentChildren }): JSX.Element {
  return (
    <section class="cf-settings-section" aria-label={title}>
      <h6 class="cf-group-title">{title}</h6>
      {children}
    </section>
  )
}

/**
 * Plugin Settings (S23): the settings of the plugin as a whole, in the platform block. A setting
 * cleared here leaves the block; the Homebridge UI is told so with the key set to undefined.
 */
/** The MQTT fields; while one holds text back, the test would not use what is shown. */
const MQTT_FIELDS: Array<PluginControlId> = ['settings.broker', 'settings.mqttPort', 'settings.mqttUser', 'settings.mqttPassword']

export function PluginSettings({ store, host, onList, onOpen, onAdd }: {
  store: Store
  host: Host
  onList: () => void
  onOpen: (index: number, tab?: TabId) => void
  onAdd: () => void
}): JSX.Element {
  const id = useId()
  const title = useRef<HTMLHeadingElement>(null)
  useTitleFocus(title)
  const block = blockOf(store.draft.value)
  const pending = store.pending.value
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, 0, value))
  const control = <K extends PluginControlId>(key: K): typeof PLUGIN_CONTROLS[K] => PLUGIN_CONTROLS[key]
  const field = (key: PluginControlId, label: string, options: { secret?: boolean, placeholder?: string, mono?: boolean } = {}): JSX.Element => {
    const setting = control(key) as Control<string>
    return (
      <TextField
        store={store}
        index={PLUGIN_SETTINGS}
        field={key}
        label={label}
        value={setting.read(block)}
        format={text => text}
        parse={text => ({ value: text })}
        write={text => edit(setting, text)}
        options={{ id: `${id}-${key}`, label, disabled: !setting.usable(block), ...options }}
      />
    )
  }
  const numberField = (key: 'settings.httpPort' | 'settings.mqttPort', label: string, placeholder?: string): JSX.Element => {
    const setting = control(key)
    return (
      <TextField
        store={store}
        index={PLUGIN_SETTINGS}
        field={key}
        label={label}
        value={setting.read(block)}
        format={value => value === undefined ? '' : String(value)}
        parse={text => key === 'settings.httpPort' ? port(text) : wholeNumber(text, 1, 65_535, t.portProblem)}
        write={value => edit(setting, value)}
        options={{ id: `${id}-${key}`, label, numeric: true, short: true, placeholder, disabled: !setting.usable(block) }}
      />
    )
  }

  const http = control('settings.http').read(block)
  const local = control('settings.localhttp').read(block)
  const token = control('settings.token').read(block)
  const videoProcessor = control('settings.videoProcessor')
  const pathHeld = pending.has(pendingKey(PLUGIN_SETTINGS, 'settings.videoProcessor'))
  const otherFfmpeg = videoProcessor.read(block).trim() !== '' || pathHeld
  const broker = control('settings.broker').read(block)
  const mqttSettings: MqttTestBody = {
    mqtt: broker,
    portmqtt: control('settings.mqttPort').read(block),
    tlsmqtt: control('settings.mqttTls').read(block),
    usermqtt: control('settings.mqttUser').read(block),
    passmqtt: control('settings.mqttPassword').read(block),
  }
  const bridge = valueIn(block, ['_bridge'])
  const shape = store.draft.value.shape
  const classicFormOpen = store.classicFormOpen.value
  const version = host.pluginVersion()

  return (
    <div class="cf-page">
      <ChipBar store={store} selected="settings" onList={onList} onOpen={onOpen} onAdd={onAdd} />
      <UnsavedBanner store={store} onOpen={onOpen} />
      <h5 class="cf-title" ref={title} tabIndex={-1}>{t.title}</h5>

      <Section title={t.http}>
        <SwitchRow
          label={t.httpSwitch}
          hint={t.httpHint}
          checked={http}
          onChange={(value) => {
            if (!value) {
              store.setPending(PLUGIN_SETTINGS, 'settings.httpPort', undefined)
            }
            edit(control('settings.http'), value)
          }}
        >
          <SettingRow label={t.port} htmlFor={`${id}-settings.httpPort`}>
            {numberField('settings.httpPort', t.labels.httpPort)}
          </SettingRow>
          <SwitchRow
            label={t.localOnly}
            hint={t.localOnlyHint}
            checked={local}
            disabled={!control('settings.localhttp').usable(block)}
            onChange={value => edit(control('settings.localhttp'), value)}
          />
          <SettingRow label={t.token} hint={t.tokenHint} htmlFor={`${id}-settings.token`}>
            <div class="cf-inline-fields cf-token">
              {field('settings.token', t.labels.token, { secret: true, mono: true })}
              <button
                type="button"
                class="btn btn-control cf-button"
                disabled={!control('settings.token').usable(block)}
                onClick={() => {
                  store.setPending(PLUGIN_SETTINGS, 'settings.token', undefined)
                  edit(control('settings.token'), newToken())
                }}
              >
                <Icon name="refresh" />
                {t.generate}
              </button>
            </div>
          </SettingRow>
          {!local && token === '' && (
            <div class="cf-info-line cf-warning-line" role="status">
              <Icon name="warning" />
              <span>{t.open}</span>
            </div>
          )}
        </SwitchRow>
      </Section>

      <Section title={t.mqtt}>
        <div class="cf-fields">
          <div class="cf-field cf-span-4">
            <label for={`${id}-settings.broker`}>{t.broker}</label>
            {field('settings.broker', t.labels.broker, { placeholder: '127.0.0.1' })}
          </div>
          <div class="cf-field cf-span-2">
            <label for={`${id}-settings.mqttPort`}>{t.mqttPort}</label>
            {numberField('settings.mqttPort', t.labels.mqttPort, '1883')}
          </div>
        </div>
        <div class="cf-row-hint">{t.brokerHint}</div>
        <SwitchRow
          label={t.tls}
          checked={control('settings.mqttTls').read(block)}
          disabled={!control('settings.mqttTls').usable(block)}
          onChange={value => edit(control('settings.mqttTls'), value)}
        />
        <div class="cf-fields">
          <div class="cf-field cf-span-3">
            <label for={`${id}-settings.mqttUser`}>{t.username}</label>
            {field('settings.mqttUser', t.labels.username)}
          </div>
          <div class="cf-field cf-span-3">
            <label for={`${id}-settings.mqttPassword`}>{t.password}</label>
            {field('settings.mqttPassword', t.labels.password, { secret: true })}
          </div>
        </div>
        <MqttTest
          host={host}
          settings={mqttSettings}
          disabled={broker.trim() === '' || MQTT_FIELDS.some(key => pending.has(pendingKey(PLUGIN_SETTINGS, key)))}
        />
      </Section>

      <Section title={t.ffmpeg}>
        <SwitchRow
          label={t.otherFfmpeg}
          hint={t.otherFfmpegHint}
          checked={otherFfmpeg}
          disabled={!videoProcessor.usable(block)}
          onChange={(value) => {
            if (value) {
              store.setPending(PLUGIN_SETTINGS, 'settings.videoProcessor', { text: '', problem: t.ffmpegPathProblem, label: t.labels.ffmpegPath })
            } else {
              store.setPending(PLUGIN_SETTINGS, 'settings.videoProcessor', undefined)
              edit(videoProcessor, '')
            }
          }}
        >
          <SettingRow label={t.ffmpegPath} hint={t.ffmpegPathHint} htmlFor={`${id}-settings.videoProcessor`}>
            <TextField
              store={store}
              index={PLUGIN_SETTINGS}
              field="settings.videoProcessor"
              label={t.labels.ffmpegPath}
              value={videoProcessor.read(block)}
              format={text => text}
              parse={text => text.trim() === '' ? { problem: t.ffmpegPathProblem } : { value: text }}
              write={text => edit(videoProcessor, text)}
              options={{ id: `${id}-settings.videoProcessor`, label: t.labels.ffmpegPath, mono: true, placeholder: '/usr/local/bin/ffmpeg' }}
            />
          </SettingRow>
        </SwitchRow>
        <FfmpegInfo host={host} path={!videoProcessor.usable(block) || pathHeld ? undefined : otherFfmpeg ? videoProcessor.read(block) : ''} />
      </Section>

      <Section title={t.bridge}>
        {typeof bridge === 'object' && bridge !== null
          ? (
              <SettingRow wide label={t.childBridge} hint={t.childBridgeHint}>
                {childBridgeUnnamed(block) && (
                  <>
                    <div class="cf-info-line">{t.childBridgeUnnamed}</div>
                    <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => store.edit(next => control('settings.name').write(next, 0, NEW_BLOCK.name))}>{t.nameChildBridge(NEW_BLOCK.name)}</button>
                  </>
                )}
              </SettingRow>
            )
          : <SettingRow wide label={t.mainBridge} hint={t.mainBridgeHint} />}
      </Section>

      <Collapsible title={t.more}>
        <SettingRow label={t.name} hint={t.nameHint} htmlFor={`${id}-settings.name`}>
          {field('settings.name', t.labels.name, { placeholder: 'Camera FFmpeg' })}
        </SettingRow>
      </Collapsible>

      <Section title={t.help}>
        <div class="cf-about">
          <Logo size={32} />
          <div>
            <div class="cf-about-name">{t.pluginName}</div>
            {version && <div class="cf-muted cf-note">{t.version(version)}</div>}
          </div>
        </div>
        {shape !== 'empty' && (
          <>
            <div class="cf-help-links">
              <button type="button" class="btn btn-link cf-link" aria-expanded={classicFormOpen} onClick={() => store.showClassicForm(!classicFormOpen)}>
                {classicFormOpen ? t.closeClassicForm : t.openClassicForm}
                <Icon name="external" size={14} />
              </button>
            </div>
            <p class="cf-muted cf-note">{t.classicFormHint}</p>
            {classicFormOpen && <p class="cf-muted cf-note" role="status">{t.classicFormOpen}</p>}
          </>
        )}
        {cameraList(store.draft.value).length > 0 && (
          <Collapsible title={shareText.open}>
            <Share store={store} host={host} />
          </Collapsible>
        )}
      </Section>
    </div>
  )
}
