import type { JSX } from 'preact'

import type { FfmpegInfoAnswer } from '../../protocol.js'
import type { Host } from '../host.js'

import { useEffect, useState } from 'preact/hooks'

import { HARDWARE_ENCODERS, hevcEncoders } from '../../../config/controls.js'
import { FFMPEG_INFO_PATH } from '../../protocol.js'
import { Icon } from '../icons.js'
import { settingsText as t } from '../strings.js'

/** How long a typed path has to stay the same before that FFmpeg is asked. */
export const FFMPEG_INFO_DELAY_MS = 800

/** The release from `ffmpeg -version`: `8.0` of `8.0-homebridge-darwin-arm64`, `7.1` of `n7.1`. */
export function shortVersion(version: string): string {
  return /^n?(\d+\.\d+(?:\.\d+)?)/.exec(version)?.[1] ?? version
}

/**
 * The encoders that matter to the plugin: its two sound formats, the graphics chips it has for
 * H.264, and the H.265 encoders it has, by name, or that it has none.
 */
export function encoderSummary(encoders: ReadonlyArray<string>): Array<{ name: string, has: boolean }> {
  const sound = ['libfdk_aac', 'libopus'].map(encoder => ({ name: t.encoderNames[encoder]!, has: encoders.includes(encoder) }))
  const chips = HARDWARE_ENCODERS.filter(encoder => encoders.includes(encoder)).map(encoder => ({ name: t.encoderNames[encoder] ?? encoder, has: true }))
  const hevc = hevcEncoders(encoders).map(encoder => t.encoderNames[encoder] ?? encoder)
  const h265 = { name: hevc.length > 0 ? t.hevcEncoders(hevc.join(', ')) : t.hevc, has: hevc.length > 0 }
  return [...sound, ...chips, h265]
}

/**
 * The version and encoders of the FFmpeg the draft names, or of the one that comes with the
 * plugin. `path` is undefined while the typed path cannot be used; nothing is asked then.
 */
export function FfmpegInfo({ host, path }: { host: Host, path: string | undefined }): JSX.Element | null {
  const [answer, setAnswer] = useState<{ path: string, info?: FfmpegInfoAnswer, failed?: boolean }>()
  useEffect(() => {
    if (path === undefined) {
      return
    }
    let current = true
    const timer = setTimeout(() => {
      host.request<FfmpegInfoAnswer>(FFMPEG_INFO_PATH, { path }).then((info) => {
        if (current) {
          setAnswer({ path, info })
        }
      }, () => {
        if (current) {
          setAnswer({ path, failed: true })
        }
      })
    }, answer === undefined ? 0 : FFMPEG_INFO_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [path])

  if (path === undefined) {
    return null
  }
  if (!answer || answer.path !== path) {
    return <div class="cf-ffmpeg-info cf-muted" role="status">{t.ffmpegChecking}</div>
  }
  if (answer.failed || !answer.info) {
    return <div class="cf-ffmpeg-info cf-muted" role="status">{t.ffmpegUnknown}</div>
  }
  const info = answer.info
  if (!info.ok) {
    return (
      <div class="cf-ffmpeg-info cf-warning-line" role="status">
        <Icon name="warning" />
        <span>{t.ffmpegMissing(info.path)}</span>
      </div>
    )
  }
  return (
    <div class="cf-ffmpeg-info" role="status">
      <span>{info.version ? t.ffmpegVersion(shortVersion(info.version)) : t.ffmpegNoVersion}</span>
      {encoderSummary(info.encoders).map(encoder => (
        <span key={encoder.name} class={encoder.has ? 'cf-encoder' : 'cf-encoder cf-encoder-missing'}>
          {encoder.name}
          <Icon name={encoder.has ? 'check' : 'close'} size={13} />
          <span class="cf-hidden">{encoder.has ? t.hasEncoder : t.lacksEncoder}</span>
        </span>
      ))}
    </div>
  )
}
