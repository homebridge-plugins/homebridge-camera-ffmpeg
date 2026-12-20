/**
 * The figures beside the preview: what FFmpeg reads, what it makes, how fast, and how the page
 * plays it.
 */
import type { StreamLine } from '../../ffmpeg/probeTypes.js'
import type { PreviewMode, PreviewStats } from '../protocol.js'

import { codecName, previewText, soundTabText } from './strings.js'

export interface StatRow {
  label: string
  value: string
  /** Something about this figure that needs doing. */
  warning?: string
}

export interface StatInput {
  stats?: PreviewStats
  mode: PreviewMode
  /**
   * The player's name, the pictures it shows a second and how long one takes from its arrival to
   * the screen, once one plays; and pictures the browser itself left out.
   */
  player?: { label: string, fps: number, delayMs?: number, browserDropped?: number }
}

/** FFmpeg working slower than this, a few seconds in, cannot keep a live view going. */
const SLOW_SPEED = 0.9
const SLOW_AFTER_US = 5_000_000

const NO_VALUE = '—'

/** FFmpeg's bitrate is an average since the start: a few seconds in, it no longer leans on the first keyframe. */
const MEASURED_AFTER_US = 5_000_000

/**
 * The bitrate of the camera's video, in whole kbit/s, while the preview passes it through: FFmpeg's
 * rate for its first output, which is then that video as it came. Undefined while the video is
 * converted, and for the first seconds.
 */
export function copiedBitrate(stats: PreviewStats | undefined): number | undefined {
  const report = stats?.report
  const progress = stats?.progress
  const output = report?.streams.find(stream => stream.direction === 'output' && stream.kind === 'video' && stream.file === 0)
  const mapping = output && report!.mappings.find(map => map.output.file === output.file && map.output.stream === output.stream)
  const input = mapping && report!.streams.find(stream => stream.direction === 'input' && stream.file === mapping.input.file && stream.stream === mapping.input.stream)
  if (!mapping?.copy || input?.kind !== 'video' || !progress?.bitrate || (progress.outTimeUs ?? 0) < MEASURED_AFTER_US) {
    return undefined
  }
  return Math.ceil(progress.bitrate)
}

function rate(sampleRate: number): string {
  return `${Number((sampleRate / 1000).toFixed(1))} kHz`
}

function videoLine(stream: StreamLine): string {
  return [
    `${codecName(stream.codec)}${stream.profile ? ` ${stream.profile}` : ''}`,
    stream.width && stream.height ? `${stream.width} × ${stream.height}` : undefined,
    stream.fps ? `${Number(stream.fps.toFixed(2))} fps` : undefined,
  ].filter(Boolean).join(' · ')
}

function soundLine(stream: StreamLine): string {
  return [
    `${codecName(stream.codec)}${stream.profile ? ` ${stream.profile}` : ''}`,
    stream.sampleRate ? rate(stream.sampleRate) : undefined,
    stream.channels ? soundTabText.channels(stream.channels) : undefined,
  ].filter(Boolean).join(' · ')
}

export function statRows({ stats, mode, player }: StatInput): Array<StatRow> {
  const report = stats?.report
  const progress = stats?.progress
  const text = previewText.stats
  const inputVideo = report?.streams.find(stream => stream.direction === 'input' && stream.kind === 'video')
  const inputSound = report?.streams.find(stream => stream.direction === 'input' && stream.kind === 'audio')
  // The first output is the picture the page gets.
  const output = report?.streams.find(stream => stream.direction === 'output' && stream.kind === 'video' && stream.file === 0)
  const mapping = output && report?.mappings.find(map => map.output.file === output.file && map.output.stream === output.stream)
  const copied = mapping ? mapping.copy : mode === 'camera'

  const rows: Array<StatRow> = [
    { label: text.input, value: inputVideo ? videoLine(inputVideo) : NO_VALUE },
    { label: text.inputSound, value: inputSound ? soundLine(inputSound) : report ? previewText.none : NO_VALUE },
  ]

  let outputValue = NO_VALUE
  if (output) {
    outputValue = copied ? `${previewText.passedThrough} · ${videoLine(output)}` : videoLine(output)
    if (progress?.bitrate && !copied) {
      outputValue += ` · ${Math.round(progress.bitrate)} kbit/s`
    }
  }
  rows.push({ label: text.output, value: outputValue })

  const encoder: StatRow = { label: text.encoder, value: NO_VALUE }
  if (copied && report) {
    encoder.value = `${previewText.none} · ${previewText.passedThroughValue}`
  } else if (mapping?.encoder || progress?.speed !== undefined) {
    const speed = progress?.speed !== undefined ? `${progress.speed.toFixed(2)}×` : undefined
    encoder.value = [mapping?.encoder, speed && previewText.realTime(speed)].filter(Boolean).join(' · ')
    if (speed && progress!.speed! < SLOW_SPEED && (progress!.outTimeUs ?? 0) > SLOW_AFTER_US) {
      encoder.warning = previewText.slowEncoder(speed)
    }
  }
  rows.push(encoder)

  rows.push({ label: text.firstPicture, value: stats?.firstPictureMs !== undefined ? `${(stats.firstPictureMs / 1000).toFixed(1)} s` : NO_VALUE })
  const dropped = progress?.dropFrames ?? (stats ? 0 : undefined)
  rows.push({
    label: text.dropped,
    value: dropped === undefined
      ? NO_VALUE
      : [
          previewText.frames(dropped),
          stats?.dropped ? previewText.leftOut(stats.dropped) : undefined,
          player?.browserDropped ? previewText.notShown(player.browserDropped) : undefined,
        ].filter(Boolean).join(' · '),
  })
  rows.push({
    label: text.player,
    value: player
      ? [`${player.label} · ${player.fps} fps`, player.delayMs !== undefined ? previewText.delay(Math.round(player.delayMs)) : undefined].filter(Boolean).join(' · ')
      : NO_VALUE,
  })
  return rows
}
