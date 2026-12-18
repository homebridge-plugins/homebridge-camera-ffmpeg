/**
 * The FFmpeg command line of the settings page's preview. It is the live view's command line, built
 * by the same functions as the plugin's (see args.ts), with the SRTP outputs replaced by pipes to the
 * page's server:
 *
 * - fd 1: the video, H.264 Annex B with an access unit delimiter before each picture and the
 *   parameter sets before each keyframe
 * - fd 3: `-progress` blocks
 * - fd 4: sound packets as FFmpeg encoded or received them, in Matroska
 * - fd 5: sound as 16 kHz mono 16-bit PCM, for what a browser cannot decode
 *
 * Pure functions, like args.ts: no Homebridge, no processes.
 */
import type { VideoConfig } from '../settings.js'
import type { LiveVideoRequest } from './args.js'

import { liveAudio, liveVideo, splitArgs, useOpus } from './args.js'

/** What the preview runs: the whole HomeKit live view, or only a read of the camera's stream. */
export type PreviewMode = 'homekit' | 'camera'

/**
 * How the video reaches the browser. Each player asks for the one it plays; H.264 Annex B is what
 * WebCodecs decoders take. A player that needs another (fragmented MP4 for a media element) adds
 * its format here and its output in {@link previewVideoOutput}.
 */
export type PreviewStreamFormat = 'h264'

export const PREVIEW_STREAM_FORMATS: ReadonlyArray<PreviewStreamFormat> = ['h264']

/** The pipes of a preview, by file descriptor. */
export const PREVIEW_PIPES = { video: 1, progress: 3, soundPackets: 4, pcm: 5 } as const

/** PCM on {@link PREVIEW_PIPES}.pcm: signed 16-bit little-endian, mono, at this rate. */
export const PREVIEW_PCM_RATE = 16000

/**
 * The Apple devices a preview can stand in for, with what they ask a live view for. The phone and
 * the away values come from HomeKit's requests in users' logs. The other two take the size HomeKit
 * offers for them and the away bitrate; they are still to be checked against a real device.
 */
export const PREVIEW_SIMULATIONS = {
  /** iPhone or iPad at home, on Wi-Fi. */
  phone: { width: 1920, height: 1080, fps: 30, maxBitrate: 802 },
  /** iPhone or iPad away from home, through a home hub. */
  away: { width: 1280, height: 720, fps: 30, maxBitrate: 299 },
  /** A small view, such as a camera tile or a notification. */
  small: { width: 640, height: 360, fps: 30, maxBitrate: 299 },
  /** Apple Watch. */
  watch: { width: 320, height: 240, fps: 15, maxBitrate: 299 },
} as const satisfies Record<string, LiveVideoRequest>

export type PreviewSimulation = keyof typeof PREVIEW_SIMULATIONS

export interface PreviewOptions {
  mode: PreviewMode
  /** The device to stand in for; only the HomeKit mode uses it. */
  simulate: PreviewSimulation
  format: PreviewStreamFormat
}

/** What the preview's sound pipes carry. */
export interface PreviewSound {
  /**
   * The packets on fd 4: `opus` for the HomeKit mode with Opus, `source` for the camera's own
   * sound in the camera mode (its codec is in FFmpeg's stream lines), none otherwise.
   */
  packets?: 'opus' | 'source'
  /** Whether fd 5 carries PCM. */
  pcm: boolean
}

export interface PreviewCommand {
  args: Array<string>
  /** The video as the live view sends it; 0 means the camera's own value. */
  video: { vcodec: string, width: number, height: number, fps: number, bitrate: number }
  /** Missing when the camera's audio is off. */
  sound?: PreviewSound
}

/** The video output for a stream format, after the encoder or the copy. */
export function previewVideoOutput(format: PreviewStreamFormat): Array<string> {
  switch (format) {
    case 'h264':
      // Video copied from MP4 or Matroska has its parameter sets beside the stream, not in it:
      // h264_mp4toannexb puts them before each keyframe, and leaves a stream already in Annex B as
      // it is. The delimiters let the page's server find where each picture starts without parsing
      // slices.
      return ['-bsf:v', 'h264_mp4toannexb,h264_metadata=aud=insert', '-f', 'h264', `pipe:${PREVIEW_PIPES.video}`]
  }
}

function soundSelection(videoConfig: VideoConfig): Array<string> {
  return videoConfig.mapaudio ? ['-map', videoConfig.mapaudio] : ['-vn', '-sn', '-dn']
}

// Matroska keeps a cluster of a second's sound before writing it; a tenth keeps the sound in step.
function soundPacketsOutput(): Array<string> {
  return ['-cluster_time_limit', '100', '-f', 'matroska', `pipe:${PREVIEW_PIPES.soundPackets}`]
}

function pcmOutput(videoConfig: VideoConfig): Array<string> {
  return [...soundSelection(videoConfig), '-codec:a', 'pcm_s16le', '-ar', `${PREVIEW_PCM_RATE}`, '-ac', '1', '-f', 's16le', `pipe:${PREVIEW_PIPES.pcm}`]
}

/** The preview's command line for a camera. */
export function previewCommand(videoConfig: VideoConfig, options: PreviewOptions): PreviewCommand {
  const args: Array<string> = []
  let video: PreviewCommand['video']
  let sound: PreviewSound | undefined
  if (options.mode === 'homekit') {
    const live = liveVideo(videoConfig, PREVIEW_SIMULATIONS[options.simulate])
    video = { vcodec: live.vcodec, width: live.width, height: live.height, fps: live.fps, bitrate: live.bitrate }
    args.push(...live.args, ...previewVideoOutput(options.format))
    if (videoConfig.audio) {
      // HomeKit takes the one codec the plugin offers it; see StreamingDelegate.
      const opus = useOpus(videoConfig.acodec)
      args.push(...liveAudio(videoConfig, { codec: opus ? 'opus' : 'aac-eld', sampleRate: opus ? 24 : 16, bitrate: 24, channels: 1 }))
      if (opus) {
        args.push(...soundPacketsOutput())
        sound = { packets: 'opus', pcm: false }
      } else {
        // Browsers cannot decode AAC-ELD. The encoder still runs, as for HomeKit, and the page
        // hears the same sound as PCM.
        args.push('-', ...pcmOutput(videoConfig))
        sound = { pcm: true }
      }
    }
  } else {
    video = { vcodec: 'copy', width: 0, height: 0, fps: 0, bitrate: 0 }
    args.push(
      ...splitArgs(videoConfig.source),
      ...(videoConfig.mapvideo ? ['-map', videoConfig.mapvideo] : ['-an', '-sn', '-dn']),
      '-codec:v',
      'copy',
      ...previewVideoOutput(options.format),
    )
    if (videoConfig.audio) {
      // Both: the server forwards the packets when the browser can decode the camera's codec, and
      // the PCM when it cannot.
      args.push(...soundSelection(videoConfig), '-codec:a', 'copy', ...soundPacketsOutput(), ...pcmOutput(videoConfig))
      sound = { packets: 'source', pcm: true }
    }
  }
  args.push('-hide_banner', '-loglevel', 'level+info', '-nostats', '-progress', `pipe:${PREVIEW_PIPES.progress}`)
  return { args, video, sound }
}
