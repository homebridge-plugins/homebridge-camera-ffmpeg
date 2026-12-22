import type { JSX } from 'preact'

import type { Control, PictureSize } from '../../../config/controls.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { Parsed } from './rows.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, GPU_DEVICE_OPTIONS, HARDWARE_ENCODERS, TURNS, valueIn } from '../../../config/controls.js'
import { inputStream, inputStreams, knownEncoders, loadRuntime } from '../facts.js'
import { Icon } from '../icons.js'
import { videoTabText as t } from '../strings.js'
import { inModernForm } from './ModernCamera.js'
import { ChoiceCard, Collapsible, isHeld, letGo, SettingRow, SwitchRow, TextField, textValue, wholeNumber } from './rows.js'

const SIZES: Array<[string, PictureSize]> = [['1920x1080', { width: 1920, height: 1080 }], ['1280x720', { width: 1280, height: 720 }], ['640x360', { width: 640, height: 360 }]]
const FRAME_RATES = [30, 25, 20, 15, 10]
const PACKET = 188

/** Whether HomeKit would get H.265 from this camera as it is. */
export function sendsHevc(camera: unknown): boolean {
  return valueIn(camera, ['videoConfig', 'vcodec']) === 'copy' && inputStream(valueIn(camera, ['videoConfig', 'source']), 'video')?.codec === 'hevc'
}

function sizeChoice(size: PictureSize): string {
  if (size.width === undefined && size.height === undefined) {
    return 'asked'
  }
  if (size.width === 0 && size.height === 0) {
    return 'same'
  }
  return SIZES.find(([, preset]) => preset.width === size.width && preset.height === size.height)?.[0] ?? 'custom'
}

function fpsChoice(fps: number | undefined): string {
  if (fps === undefined) {
    return 'asked'
  }
  return fps === 0 ? 'same' : FRAME_RATES.includes(fps) ? String(fps) : 'custom'
}

function packetSize(text: string): Parsed<number | undefined> {
  const parsed = wholeNumber(text, PACKET, 65535, t.packetSizeProblem)
  return parsed.value !== undefined && parsed.value % PACKET !== 0 ? { problem: t.packetSizeProblem } : parsed
}

/** The Video tab: how video reaches HomeKit, its limits, and how the picture is turned. */
export function VideoTab({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element {
  useEffect(() => loadRuntime(host), [])
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const source = valueIn(camera, ['videoConfig', 'source'])
  const codec = inputStream(source, 'video')?.codec

  const encoder = CONTROLS['video.encoder']
  const custom = !encoder.usable(camera)
  const vcodec = encoder.read(camera)
  const passthrough = !custom && vcodec === 'copy'
  const hardware = !custom && HARDWARE_ENCODERS.includes(vcodec)
  const encoders = knownEncoders()
  const offered = encoders ? HARDWARE_ENCODERS.filter(name => encoders.includes(name)) : HARDWARE_ENCODERS
  const hardwareList = hardware && !offered.includes(vcodec) ? [vcodec, ...offered] : offered
  // The encoder the user chose last on this visit; what this FFmpeg has first otherwise.
  const [chip, setChip] = useState<string>()
  const gpu = CONTROLS['video.gpuDevice']
  const gpuKind = vcodec === 'h264_qsv' ? 'qsv' : vcodec === 'h264_vaapi' ? 'vaapi' : undefined
  const gpuOn = gpu.usable(camera) && gpu.read(camera)

  const size = CONTROLS['video.size'].read(camera)
  const [customSize, setCustomSize] = useState(isHeld(store, index, 'video.width', 'video.height'))
  const sizeShown = customSize ? 'custom' : sizeChoice(size)
  const fps = CONTROLS['video.fps'].read(camera)
  const [customFps, setCustomFps] = useState(isHeld(store, index, 'video.fps'))
  const fpsShown = customFps ? 'custom' : fpsChoice(fps)
  const bitrate = CONTROLS['video.bitrate'].read(camera)
  const [limitOn, setLimitOn] = useState(isHeld(store, index, 'video.bitrate'))
  const noLimit = bitrate === undefined && !limitOn
  const turn = CONTROLS['video.turn']
  const tracks = inputStreams(source, 'video')
  const mapvideo = CONTROLS['video.mapvideo'].read(camera)
  const number = (value: number | undefined): string => value === undefined ? '' : String(value)
  const limitsHint = passthrough ? <span class="cf-row-hint">{t.limitsOff}</span> : undefined
  // Passed-through video takes no filter; the newer form's tiers have a note of their own.
  const turnNotLive = passthrough && !inModernForm(camera) && turn.usable(camera) && turn.read(camera) !== 'none'

  return (
    <div class="cf-rows">
      {inModernForm(camera) && (
        <div class="cf-info-line">
          <Icon name="info" />
          <span>{t.modernNote}</span>
        </div>
      )}
      <h6 class="cf-group-title">{t.how}</h6>
      {custom
        ? (
            <div class="cf-info-line">
              <code class="cf-mono">{t.customEncoder(String(valueIn(camera, ['videoConfig', 'vcodec'])))}</code>
              <span class="cf-muted">{t.customHint}</span>
            </div>
          )
        : (
            <div class="cf-choices" role="radiogroup" aria-label={t.how}>
              <ChoiceCard
                name={`${id}-encoder`}
                checked={passthrough}
                disabled={codec === 'hevc' && !passthrough}
                title={t.copy}
                hint={codec === 'hevc' ? <span class={passthrough ? 'cf-bad-text' : undefined}>{t.copyHevc}</span> : t.copyHint}
                badge={codec === 'h264' ? t.recommended : undefined}
                onSelect={() => {
                  letGo(store, index, 'video.width', 'video.height', 'video.fps', 'video.bitrate')
                  edit(encoder, 'copy')
                }}
              />
              <ChoiceCard name={`${id}-encoder`} checked={!passthrough && !hardware} title={t.software} onSelect={() => edit(encoder, 'libx264')} />
              <ChoiceCard
                name={`${id}-encoder`}
                checked={hardware}
                disabled={!hardware && hardwareList.length === 0}
                title={t.hardware}
                hint={hardwareList.length === 0 ? t.noHardware : t.hardwareHint}
                onSelect={() => edit(encoder, chip && hardwareList.includes(chip) ? chip : hardwareList[0])}
              >
                <select
                  class="form-select cf-narrow"
                  aria-label={t.hardwareEncoder}
                  value={vcodec}
                  onChange={(event) => {
                    setChip(event.currentTarget.value)
                    edit(encoder, event.currentTarget.value)
                  }}
                >
                  {hardwareList.map(name => <option key={name} value={name}>{offered.includes(name) ? name : t.notFound(name)}</option>)}
                </select>
                {gpu.usable(camera) && (gpuKind || gpuOn) && (
                  <div class="form-check cf-check">
                    <input class="form-check-input" type="checkbox" id={`${id}-gpu`} checked={gpuOn} onChange={event => edit(gpu, event.currentTarget.checked)} />
                    <label class="form-check-label" for={`${id}-gpu`}>{t.gpuDevice}</label>
                    <div class="cf-row-hint">{t.gpuDeviceHint(GPU_DEVICE_OPTIONS[gpuKind ?? 'vaapi'].map(option => option.join(' ')).join(' '))}</div>
                  </div>
                )}
              </ChoiceCard>
            </div>
          )}
      <hr class="cf-divider" />
      <SettingRow label={t.size} hint={limitsHint} htmlFor={`${id}-size`}>
        <select
          id={`${id}-size`}
          class="form-select cf-narrow"
          value={sizeShown}
          disabled={passthrough || !CONTROLS['video.size'].usable(camera)}
          onChange={(event) => {
            const choice = event.currentTarget.value
            setCustomSize(choice === 'custom')
            if (choice !== 'custom') {
              letGo(store, index, 'video.width', 'video.height')
              edit(CONTROLS['video.size'], choice === 'asked' ? {} : choice === 'same' ? { width: 0, height: 0 } : SIZES.find(([key]) => key === choice)![1])
            }
          }}
        >
          <option value="asked">{t.asked}</option>
          {SIZES.map(([key, preset]) => <option key={key} value={key}>{`${preset.width} \u00D7 ${preset.height}`}</option>)}
          <option value="same">{t.sameAsCamera}</option>
          <option value="custom">{t.custom}</option>
        </select>
        {sizeShown === 'custom' && (
          <div class="cf-inline-fields">
            {(['width', 'height'] as const).map(side => (
              <TextField
                key={side}
                store={store}
                index={index}
                field={`video.${side}`}
                label={side === 'width' ? t.width : t.height}
                value={size[side]}
                format={number}
                parse={text => wholeNumber(text, 0, 16384, t.wholeNumber(0))}
                write={value => edit(CONTROLS['video.size'], { ...size, [side]: value })}
                options={{ numeric: true, label: side === 'width' ? t.width : t.height, placeholder: side === 'width' ? t.width : t.height, disabled: passthrough }}
              />
            ))}
          </div>
        )}
      </SettingRow>
      <SettingRow label={t.fps} hint={limitsHint} htmlFor={`${id}-fps`}>
        <select
          id={`${id}-fps`}
          class="form-select cf-narrow"
          value={fpsShown}
          disabled={passthrough || !CONTROLS['video.fps'].usable(camera)}
          onChange={(event) => {
            const choice = event.currentTarget.value
            setCustomFps(choice === 'custom')
            if (choice !== 'custom') {
              letGo(store, index, 'video.fps')
              edit(CONTROLS['video.fps'], choice === 'asked' ? undefined : choice === 'same' ? 0 : Number(choice))
            }
          }}
        >
          <option value="asked">{t.asked}</option>
          {FRAME_RATES.map(rate => <option key={rate} value={String(rate)}>{t.fpsValue(rate)}</option>)}
          <option value="same">{t.sameAsCamera}</option>
          <option value="custom">{t.custom}</option>
        </select>
        {fpsShown === 'custom' && (
          <div class="cf-inline-fields">
            <TextField
              store={store}
              index={index}
              field="video.fps"
              label={t.fps}
              value={fps}
              format={number}
              parse={text => wholeNumber(text, 0, 120, t.wholeNumber(0))}
              write={value => edit(CONTROLS['video.fps'], value)}
              options={{ numeric: true, label: t.fps, disabled: passthrough }}
            />
          </div>
        )}
      </SettingRow>
      <SettingRow label={t.bitrate} hint={limitsHint} htmlFor={`${id}-bitrate`}>
        <div class="cf-inline-fields">
          <TextField
            store={store}
            index={index}
            field="video.bitrate"
            label={t.bitrate}
            value={bitrate}
            format={number}
            parse={text => wholeNumber(text, 1, 1_000_000, t.wholeNumber(1))}
            write={value => edit(CONTROLS['video.bitrate'], value)}
            options={{ id: `${id}-bitrate`, numeric: true, disabled: passthrough || noLimit || !CONTROLS['video.bitrate'].usable(camera) }}
          />
          <span class="cf-muted">{t.kbits}</span>
          <div class="form-check cf-check">
            <input
              class="form-check-input"
              type="checkbox"
              id={`${id}-nolimit`}
              checked={noLimit}
              disabled={passthrough || !CONTROLS['video.bitrate'].usable(camera)}
              onChange={(event) => {
                const on = event.currentTarget.checked
                setLimitOn(!on)
                if (on) {
                  letGo(store, index, 'video.bitrate')
                  edit(CONTROLS['video.bitrate'], undefined)
                }
              }}
            />
            <label class="form-check-label" for={`${id}-nolimit`}>{t.noLimit}</label>
          </div>
        </div>
      </SettingRow>
      <SwitchRow label={t.forceMax} hint={passthrough ? t.limitsOff : t.forceMaxHint} checked={CONTROLS['video.forceMax'].read(camera)} disabled={passthrough || !CONTROLS['video.forceMax'].usable(camera)} onChange={on => edit(CONTROLS['video.forceMax'], on)} />
      <SettingRow label={t.maxStreams} htmlFor={`${id}-streams`}>
        <TextField
          store={store}
          index={index}
          field="video.maxStreams"
          label={t.maxStreams}
          value={CONTROLS['video.maxStreams'].read(camera)}
          format={number}
          parse={text => wholeNumber(text, 1, 99, t.wholeNumber(1))}
          write={value => edit(CONTROLS['video.maxStreams'], value)}
          options={{ id: `${id}-streams`, numeric: true, short: true, placeholder: '2', disabled: !CONTROLS['video.maxStreams'].usable(camera) }}
        />
      </SettingRow>
      <SettingRow label={t.turn} htmlFor={`${id}-turn`}>
        {turn.usable(camera)
          ? (
              <select id={`${id}-turn`} class="form-select cf-narrow" value={turn.read(camera)} onChange={event => edit(turn, event.currentTarget.value)}>
                {Object.keys(TURNS).map(key => <option key={key} value={key}>{t.turns[key]}</option>)}
              </select>
            )
          : (
              <div class="cf-info-line">
                <span>{t.customFilters}</span>
                <code class="cf-mono">{String(valueIn(camera, ['videoConfig', 'videoFilter']))}</code>
                <span class="cf-muted">{t.customHint}</span>
              </div>
            )}
        {turnNotLive && (
          <div class="cf-info-line cf-warning-line" role="status">
            <span>{t.turnNotLive}</span>
            <button
              type="button"
              class="btn btn-control cf-button cf-small-button"
              onClick={() => {
                edit(encoder, 'libx264')
                document.getElementById(`${id}-turn`)?.focus()
              }}
            >
              {t.convertInstead}
            </button>
          </div>
        )}
      </SettingRow>
      <Collapsible title={t.more} held={isHeld(store, index, 'video.packetSize')}>
        <SettingRow label={t.encoderOptions} htmlFor={`${id}-encoder-options`}>
          <TextField
            store={store}
            index={index}
            field="video.encoderOptions"
            label={t.encoderOptions}
            value={CONTROLS['video.encoderOptions'].read(camera)}
            format={text => text}
            parse={text => ({ value: text })}
            write={text => edit(CONTROLS['video.encoderOptions'], text)}
            options={{ id: `${id}-encoder-options`, mono: true, placeholder: hardware ? '-bf 0' : t.encoderOptionsPlaceholder, disabled: passthrough || !CONTROLS['video.encoderOptions'].usable(camera) }}
          />
        </SettingRow>
        <SettingRow label={t.mapvideo} htmlFor={`${id}-map`}>
          {tracks.length > 1 && (mapvideo === '' || tracks.some(line => `${line.file}:${line.stream}` === mapvideo))
            ? (
                <select id={`${id}-map`} class="form-select cf-narrow" value={mapvideo} onChange={event => edit(CONTROLS['video.mapvideo'], event.currentTarget.value)}>
                  <option value="">{t.mapvideoAll}</option>
                  {tracks.map(line => <option key={`${line.file}:${line.stream}`} value={`${line.file}:${line.stream}`}>{t.mapvideoTrack(line)}</option>)}
                </select>
              )
            : (
                <TextField
                  store={store}
                  index={index}
                  field="video.mapvideo"
                  label={t.mapvideo}
                  value={mapvideo}
                  format={text => text}
                  parse={text => textValue(text.trim()).value === undefined ? { value: '' } : { value: text.trim() }}
                  write={text => edit(CONTROLS['video.mapvideo'], text)}
                  options={{ id: `${id}-map`, mono: true, placeholder: '0:0', disabled: !CONTROLS['video.mapvideo'].usable(camera) }}
                />
              )}
        </SettingRow>
        <SettingRow label={t.packetSize} htmlFor={`${id}-packet`}>
          <TextField
            store={store}
            index={index}
            field="video.packetSize"
            label={t.packetSize}
            value={CONTROLS['video.packetSize'].read(camera)}
            format={number}
            parse={packetSize}
            write={value => edit(CONTROLS['video.packetSize'], value)}
            options={{ id: `${id}-packet`, numeric: true, short: true, placeholder: '1316', disabled: !CONTROLS['video.packetSize'].usable(camera) }}
          />
        </SettingRow>
      </Collapsible>
    </div>
  )
}
