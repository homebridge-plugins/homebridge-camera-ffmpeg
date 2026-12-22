import type { ComponentChildren, JSX } from 'preact'

import type { StreamReport } from '../../ffmpeg/probeTypes.js'
import type { PreviewMode, PreviewSimulation } from '../protocol.js'
import type { Host } from './host.js'
import type { SoundOutput } from './player/audio.js'
import type { CompatReason, PlayerOptions } from './player/client.js'

import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import { PREVIEW_SIMULATIONS } from '../protocol.js'
import { copyText } from './clipboard.js'
import { Icon } from './icons.js'
import { openLong } from './openLong.js'
import { PreviewPlayer } from './player/client.js'
import { SILENCE_DB } from './player/sound.js'
import { copiedBitrate, statRows } from './previewStats.js'
import { SnapshotTest } from './SnapshotTest.js'
import { failureText, previewText } from './strings.js'

const STILL_TRYING_SECONDS = 10
const OUTPUT_LINES = 20

export interface PreviewCamera {
  name: string
  videoConfig: Record<string, unknown> | undefined
  /** The camera's onvif block, for Test Snapshot to sign in and ask for the snapshot address. */
  onvif?: unknown
}

/** The camera's stream a preview reads: the main one, `source`, or the small one, `subSource`. */
export type PreviewedStream = 'source' | 'subSource'

/**
 * The videoConfig a preview sends for a stream, and the stream address it reads. The small stream
 * is read in place of `source`, without `mapvideo` and `mapaudio`, which pick tracks of `source`.
 */
export function previewedConfig(videoConfig: Record<string, unknown> | undefined, stream: PreviewedStream): { videoConfig: Record<string, unknown>, address: unknown } {
  const config = videoConfig ?? {}
  if (stream === 'subSource' && typeof config.subSource === 'string' && config.subSource.trim() !== '') {
    const rest = Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'mapvideo' && key !== 'mapaudio'))
    return { videoConfig: { ...rest, source: config.subSource }, address: config.subSource }
  }
  return { videoConfig: config, address: config.source }
}

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Where a level sits on the meter, from silence to full scale. */
function meterPercent(db: number): number {
  return Math.max(0, Math.min(100, (db - SILENCE_DB) / -SILENCE_DB * 100))
}

/**
 * The level of the sound, worked out from the samples whether the sound is on or not, and the
 * button that turns it on. Off at first.
 */
function SoundMeter({ output, failed }: { output: SoundOutput, failed: boolean }): JSX.Element {
  const muted = output.muted.value
  const level = output.level.value
  const zone = level >= -3 ? 'cf-meter-loud' : level >= -12 ? 'cf-meter-high' : ''
  return (
    <span class="cf-chip cf-sound">
      <button
        type="button"
        class="cf-icon-button"
        aria-label={muted ? previewText.soundOn : previewText.soundOff}
        title={muted ? previewText.soundOn : previewText.soundOff}
        // In the click itself: a browser lets a page start sound only then.
        onClick={() => output.setMuted(!muted)}
      >
        <Icon name={muted ? 'muted' : 'sound'} size={16} />
      </button>
      {failed
        ? <span>{previewText.soundFailed}</span>
        : (
            <>
              <span
                class="cf-meter"
                tabIndex={-1}
                role="meter"
                aria-label={previewText.soundLevel}
                aria-valuemin={SILENCE_DB}
                aria-valuemax={0}
                aria-valuenow={Math.round(level)}
                aria-valuetext={previewText.decibels(level)}
              >
                <span class={`cf-meter-level ${zone}`} style={{ width: `${meterPercent(level)}%` }} />
                <span class="cf-meter-peak" style={{ left: `${meterPercent(output.peak.value)}%` }} />
              </span>
              <span class="cf-meter-number" aria-hidden="true">{previewText.decibels(level)}</span>
            </>
          )}
    </span>
  )
}

/**
 * Why the preview is a Compatibility view: the reason, and what it means, a click away. Not a
 * failure: the camera plays, ten pictures a second.
 */
function CompatNotice({ reason, mode }: { reason: CompatReason, mode: PreviewMode }): JSX.Element {
  const [why, setWhy] = useState(false)
  const t = previewText.compat
  return (
    <div class="alert alert-info cf-alert cf-preview-compat" role="status">
      <Icon name="info" />
      <div>
        {t[reason]}
        {reason !== 'slow' && openLong() && ` ${t.openLong}`}
        {mode === 'homekit' && ` ${t.realEncoder}`}
        {' '}
        <button type="button" class="btn btn-link cf-link" aria-expanded={why} onClick={() => setWhy(!why)}>{t.why}</button>
        {why && <div class="cf-preview-compat-why">{t.whyText}</div>}
      </div>
    </div>
  )
}

/**
 * The preview: one camera at a time, nothing until START PREVIEW, and every state saying what
 * happened and what to do next.
 */
export function PreviewPanel({ host, camera, playerOptions, onReport, onBitrate, soundCheck, streamCheck, chooseStream = false, passedThrough = false, failureActions, restart, initialMode = 'homekit' }: {
  host: Host
  camera: PreviewCamera
  playerOptions?: PlayerOptions
  /** The mode the panel starts in. */
  initialMode?: PreviewMode
  /** Called with what FFmpeg found in the camera's stream, once it says, and the stream address it read. */
  onReport?: (report: StreamReport, address: unknown) => void
  /** Called with the bitrate of the camera's video, in kbit/s, as measured while the preview passes it through. */
  onBitrate?: (address: unknown, kbps: number) => void
  /** Each new count starts the preview in this mode, if it is not running, and moves the focus to its sound meter. */
  soundCheck?: { count: number, mode: PreviewMode }
  /** Each new count shows this stream of the camera as it is, unless the preview already does. */
  streamCheck?: { count: number, stream: PreviewedStream }
  /** Offers the camera's small stream, subSource, beside its main one, for Camera stream only. */
  chooseStream?: boolean
  /** HomeKit gets the camera's streams as they are, in its newer form: What HomeKit gets then shows them so. */
  passedThrough?: boolean
  /** Shown under a failure: other things to try, such as another address. */
  failureActions?: ComponentChildren
  /** Each new count starts the preview again, with the camera as it is then. */
  restart?: number
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const wantsMeter = useRef(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const output = useRef<HTMLPreElement>(null)
  const [player, setPlayer] = useState<PreviewPlayer>()
  // On a phone, whether its options show; a wider page always shows them.
  const [unfolded, setUnfolded] = useState(false)
  const [mode, setMode] = useState<PreviewMode>(initialMode)
  const [simulate, setSimulate] = useState<PreviewSimulation>('phone')
  const [chosenStream, setChosenStream] = useState<PreviewedStream>('source')
  const subSource = camera.videoConfig?.subSource
  const hasSmall = chooseStream && typeof subSource === 'string' && subSource.trim() !== ''
  const stream: PreviewedStream = hasSmall ? chosenStream : 'source'
  // What the server is asked for: the stream as it is, where that is what HomeKit gets.
  const askedFor = (chosen: PreviewMode): PreviewMode => passedThrough ? 'camera' : chosen
  const shownMode = askedFor(mode)
  // The stream address the running preview reads, for what it finds.
  const address = useRef<unknown>(undefined)
  const [settingsChanged, setSettingsChanged] = useState(false)
  const [showOutput, setShowOutput] = useState(false)
  const [copied, setCopied] = useState<boolean>()
  const [elapsed, setElapsed] = useState(0)
  const [granted, setGranted] = useState(0)
  const configKey = useMemo(() => JSON.stringify([camera.videoConfig ?? {}, passedThrough]), [camera.videoConfig, passedThrough])

  useEffect(() => {
    const created = new PreviewPlayer(host, canvas.current!, { video: video.current ?? undefined, ...playerOptions })
    setPlayer(created)
    return () => created.dispose()
  }, [host])

  const phase = player?.phase.value ?? 'idle'
  const running = phase === 'loading' || phase === 'connecting' || phase === 'playing'

  const start = (options: { mode: PreviewMode, simulate: PreviewSimulation, stream?: PreviewedStream } = { mode, simulate, stream }): void => {
    if (!player || !canvas.current) {
      return
    }
    const scale = Math.min(2, globalThis.devicePixelRatio || 1)
    canvas.current.width = Math.round(canvas.current.clientWidth * scale) || 800
    canvas.current.height = Math.round(canvas.current.clientHeight * scale) || 450
    setSettingsChanged(false)
    setShowOutput(false)
    setCopied(undefined)
    setElapsed(0)
    setGranted(0)
    // In the standard form, HomeKit gets the main stream; the small one is shown only as it is.
    const asked = askedFor(options.mode)
    const previewed = previewedConfig(camera.videoConfig, asked === 'camera' ? options.stream ?? stream : 'source')
    address.current = previewed.address
    void player.start({ videoConfig: previewed.videoConfig, mode: asked, simulate: options.simulate })
  }

  // A change to the camera's settings ends the preview: what it shows is no longer what they say.
  const lastConfig = useRef(configKey)
  useEffect(() => {
    if (lastConfig.current !== configKey) {
      lastConfig.current = configKey
      if (player && running) {
        player.stop()
        setSettingsChanged(true)
      }
    }
  }, [configKey])

  useEffect(() => {
    if (phase !== 'loading' && phase !== 'connecting') {
      return
    }
    const timer = setInterval(() => setElapsed(seconds => seconds + 1), 1000)
    return () => clearInterval(timer)
  }, [phase])

  const changeOptions = (next: { mode: PreviewMode, simulate: PreviewSimulation, stream: PreviewedStream }): void => {
    setMode(next.mode)
    setSimulate(next.simulate)
    setChosenStream(next.stream)
    // The options are the preview's own: it starts again with them.
    if (running) {
      start(next)
    }
  }

  useEffect(() => {
    if (restart) {
      start()
    }
  }, [restart])

  useEffect(() => {
    if (!soundCheck?.count) {
      return
    }
    wantsMeter.current = true
    root.current?.scrollIntoView?.({ block: 'nearest' })
    if (!running) {
      // The sound checked is the main stream's, which the camera sends to HomeKit.
      setMode(soundCheck.mode)
      setChosenStream('source')
      start({ mode: soundCheck.mode, simulate, stream: 'source' })
    }
  }, [soundCheck?.count])

  // A check asked for before this panel was made, such as for another camera, is not this one's.
  const streamChecked = useRef(streamCheck?.count)
  useEffect(() => {
    if (!streamCheck?.count || streamCheck.count === streamChecked.current) {
      return
    }
    streamChecked.current = streamCheck.count
    root.current?.scrollIntoView?.({ block: 'nearest' })
    const wanted = hasSmall ? streamCheck.stream : 'source'
    if (running && shownMode === 'camera' && stream === wanted) {
      return
    }
    setMode('camera')
    setChosenStream(wanted)
    start({ mode: 'camera', simulate, stream: wanted })
  }, [streamCheck?.count])
  // The sound meter appears once the sound plays; the focus waits for it.
  useEffect(() => {
    if (!wantsMeter.current) {
      return
    }
    const meter = root.current?.querySelector<HTMLElement>('.cf-meter')
    if (meter) {
      meter.focus()
      wantsMeter.current = false
    } else if (phase === 'ended' || phase === 'failed') {
      wantsMeter.current = false
    }
  })

  const report = player?.stats.value?.report
  useEffect(() => {
    if (report) {
      onReport?.(report, address.current)
    }
  }, [report])
  const measured = copiedBitrate(player?.stats.value)
  useEffect(() => {
    if (measured !== undefined) {
      onBitrate?.(address.current, measured)
    }
  }, [measured])

  const started = player?.started.value
  const failure = player?.failure.value
  const endReason = player?.endReason.value
  const playerEntry = player?.player.value
  const rows = statRows({
    stats: player?.stats.value,
    mode: shownMode,
    player: playerEntry && phase === 'playing'
      ? { label: previewText.players[playerEntry.name], fps: player!.fps.value, delayMs: player!.delayMs.value, browserDropped: player!.browserDropped.value }
      : undefined,
  })
  const remaining = player?.remainingSeconds.value ?? 0
  const canExtend = started !== undefined && started.limitSeconds + granted < started.maxSeconds

  let overlay: JSX.Element | null = null
  if (settingsChanged && !running) {
    overlay = (
      <div class="cf-preview-message" role="status">
        <div>{previewText.settingsChanged}</div>
        <button type="button" class="btn btn-primary cf-button" onClick={() => start()}>{previewText.restart}</button>
      </div>
    )
  } else if (phase === 'idle') {
    overlay = (
      <div class="cf-preview-message">
        <button type="button" class="cf-preview-play" aria-hidden="true" tabIndex={-1} onClick={() => start()}>
          <Icon name="play" size={36} strokeWidth={1.5} />
        </button>
        <button type="button" class="btn btn-primary cf-button" onClick={() => start()}>{previewText.start}</button>
        <div class="cf-preview-hint">{previewText.startHint}</div>
      </div>
    )
  } else if (phase === 'loading' || phase === 'connecting') {
    overlay = (
      <div class="cf-preview-message" role="status">
        <div class="spinner-border spinner-border-sm" aria-hidden="true" />
        <div>
          {phase === 'loading' && elapsed < 2 ? previewText.loading : previewText.connecting}
          {/* Outside the words read out: a number that changes every second would be read every second. */}
          {phase === 'connecting' || elapsed >= 2 ? <span class="cf-preview-seconds" aria-hidden="true">{` ${previewText.seconds(elapsed)}`}</span> : null}
        </div>
        {elapsed >= STILL_TRYING_SECONDS && <div class="cf-preview-hint">{previewText.stillTrying}</div>}
        <button type="button" class="btn btn-control cf-button" onClick={() => player?.stop()}>{previewText.cancel}</button>
      </div>
    )
  } else if (phase === 'ended' && endReason && endReason !== 'failed') {
    const limitSeconds = (started?.limitSeconds ?? 60) + granted
    overlay = (
      <div class="cf-preview-message" role="status">
        <div>{endReason === 'limit' ? previewText.ended.limit(limitSeconds) : previewText.ended[endReason]}</div>
        <button type="button" class="btn btn-primary cf-button" onClick={() => start()}>{previewText.startAgain}</button>
      </div>
    )
  } else if (phase === 'failed' && failure) {
    const { title, hint } = failureText(failure, shownMode, playerEntry?.name, passedThrough)
    const lines = (failure.output ?? []).slice(-OUTPUT_LINES)
    overlay = (
      <div class="cf-preview-message cf-preview-failed" role="alert">
        <span class="cf-preview-error-icon"><Icon name="error" size={28} /></span>
        <div class="cf-preview-title">{title}</div>
        {failure.line && <code class="cf-preview-line">{failure.line}</code>}
        {hint && <div class="cf-preview-hint">{hint}</div>}
        <div class="cf-preview-buttons">
          {lines.length > 0 && (
            <button type="button" class="btn btn-control cf-button" aria-expanded={showOutput} onClick={() => setShowOutput(!showOutput)}>
              {showOutput ? previewText.hideOutput : previewText.showOutput}
            </button>
          )}
          {lines.length > 0 && (
            <button type="button" class="btn btn-control cf-button" onClick={() => void copyText(lines.join('\n'), output.current).then(setCopied)}>
              {previewText.copy}
            </button>
          )}
          <button type="button" class="btn btn-primary cf-button" onClick={() => start()}>{previewText.tryAgain}</button>
        </div>
        {copied !== undefined && <div class="cf-preview-hint" role="status">{copied ? previewText.copied : previewText.copyFailed}</div>}
        {failureActions && <div class="cf-preview-buttons cf-preview-alternatives">{failureActions}</div>}
      </div>
    )
  }

  const dim = phase === 'ended' || phase === 'failed' || settingsChanged

  const compatReason = player?.compatReason.value
  const builtin = playerEntry?.stream === 'fmp4'

  return (
    <div class="cf-preview" ref={root}>
      {compatReason && running && !settingsChanged && <CompatNotice reason={compatReason} mode={shownMode} />}
      <div class={`cf-preview-screen${dim ? ' cf-preview-dim' : ''}${phase === 'failed' && !settingsChanged ? ' cf-preview-has-failure' : ''}`}>
        <canvas ref={canvas} class="cf-preview-canvas" aria-label={camera.name} role="img" hidden={builtin} />
        {/* The Built-in player's element: the browser shows its pictures itself. */}
        <video ref={video} class="cf-preview-canvas" aria-label={camera.name} muted playsInline hidden={!builtin} />
        {phase === 'playing' && !settingsChanged && (
          <>
            <div class="cf-preview-top">
              <span class="cf-chip cf-chip-live">
                {previewText.live}
                <span aria-label={previewText.timeLeft}>{clock(remaining)}</span>
              </span>
              <button type="button" class="btn btn-control cf-button cf-preview-stop" onClick={() => player?.stop()}>{previewText.stop}</button>
            </div>
            {player?.keyframesOnly.value && <div class="cf-preview-notice" role="status">{previewText.keyframesOnly}</div>}
            <div class="cf-preview-bottom">
              {player?.soundFormat.value && <SoundMeter output={player.sound} failed={player.soundError.value !== undefined} />}
              <span class="cf-preview-spacer" />
              {playerEntry && <span class="cf-chip" title={previewText.playerHints[playerEntry.name]}>{previewText.players[playerEntry.name]}</span>}
              {canExtend && (
                <button
                  type="button"
                  class="btn btn-control cf-button"
                  aria-label={previewText.extendLabel}
                  onClick={() => {
                    setGranted(seconds => seconds + 60)
                    void player?.extend()
                  }}
                >
                  {previewText.extend}
                </button>
              )}
            </div>
          </>
        )}
        {overlay}
        {showOutput && failure && <pre ref={output} class="cf-preview-output">{(failure.output ?? []).slice(-OUTPUT_LINES).join('\n')}</pre>}
      </div>
      <div class={`cf-preview-side${unfolded ? '' : ' cf-preview-folded'}`}>
        <button type="button" class="cf-preview-fold" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
          <Icon name={unfolded ? 'chevronDown' : 'chevronRight'} />
          {previewText.options}
        </button>
        <fieldset class="cf-preview-options">
          <legend class="cf-hidden">{previewText.mode}</legend>
          {(['homekit', 'camera'] as const).map(value => (
            <label class="cf-radio" key={value} title={passedThrough && value === 'homekit' ? previewText.modeHints.passedThrough : previewText.modeHints[value]}>
              <input type="radio" name="cf-preview-mode" value={value} checked={mode === value} onChange={() => changeOptions({ mode: value, simulate, stream })} />
              {previewText.modes[value]}
            </label>
          ))}
          <label class="cf-select">
            <span>{previewText.simulate}</span>
            <select
              class="form-select form-select-sm"
              value={simulate}
              disabled={shownMode === 'camera'}
              onChange={event => changeOptions({ mode, simulate: event.currentTarget.value as PreviewSimulation, stream })}
            >
              {(Object.keys(PREVIEW_SIMULATIONS) as Array<PreviewSimulation>).map(value => (
                <option key={value} value={value}>{previewText.simulations[value]}</option>
              ))}
            </select>
          </label>
          {hasSmall && (
            <label class="cf-select">
              <span>{previewText.stream}</span>
              <select
                class="form-select form-select-sm"
                value={stream}
                disabled={shownMode !== 'camera'}
                onChange={event => changeOptions({ mode, simulate, stream: event.currentTarget.value as PreviewedStream })}
              >
                {(['source', 'subSource'] as const).map(value => (
                  <option key={value} value={value}>{previewText.streams[value]}</option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        {(running || player?.stats.value) && (
          <dl class="cf-stats">
            {rows.map(row => (
              <div class="cf-stat" key={row.label}>
                <dt>{row.label}</dt>
                <dd>
                  <span class={row.warning ? 'cf-stat-warning' : undefined}>{row.value}</span>
                  {row.warning && <div class="cf-stat-warning-text" role="status">{row.warning}</div>}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <SnapshotTest host={host} camera={camera} />
      </div>
    </div>
  )
}
