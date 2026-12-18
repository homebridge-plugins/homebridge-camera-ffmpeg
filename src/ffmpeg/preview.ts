/**
 * The FFmpeg command line of the settings page's preview. It is the live view's command line, built
 * by the same functions as the plugin's (see args.ts), with the SRTP outputs replaced by pipes to the
 * page's server:
 *
 * - fd 1: the video, H.264 Annex B with an access unit delimiter before each picture and the
 *   parameter sets before each keyframe; for the `jpeg` format, the video in NUT, whatever its
 *   codec, for a second FFmpeg that makes the pictures (see pictureArgs())
 * - fd 3: `-progress` blocks
 * - fd 4: sound packets as FFmpeg encoded or received them, in Matroska
 * - fd 5: sound as 16 kHz mono 16-bit PCM, for what a browser cannot decode
 *
 * Pure functions, like args.ts: no Homebridge, no processes.
 */
import type { PreviewMode, PreviewSimulation, PreviewStreamFormat } from '../homebridge-ui/protocol.js'
import type { VideoConfig } from '../settings.js'

import { PREVIEW_SIMULATIONS } from '../homebridge-ui/protocol.js'
import { liveAudio, liveVideo, splitArgs, useOpus } from './args.js'

export type { PreviewMode, PreviewSimulation, PreviewStreamFormat }
export { PREVIEW_SIMULATIONS }

export const PREVIEW_STREAM_FORMATS: ReadonlyArray<PreviewStreamFormat> = ['h264', 'h265', 'fmp4', 'jpeg']

/** The pipes of a preview, by file descriptor. */
export const PREVIEW_PIPES = { video: 1, progress: 3, soundPackets: 4, pcm: 5 } as const

/** PCM on {@link PREVIEW_PIPES}.pcm: signed 16-bit little-endian, mono, at this rate. */
export const PREVIEW_PCM_RATE = 16000

/** The pictures of the `jpeg` format: at most this many a second, at most this wide. */
export const PREVIEW_PICTURES = { fps: 10, width: 640 } as const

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
  /**
   * For the `jpeg` format, a second FFmpeg: it reads the first one's video on stdin and writes the
   * pictures on stdout. The other formats have none.
   */
  pictures?: Array<string>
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
    case 'h265':
      // The same for a camera's H.265, passed through for a browser that can decode it.
      return ['-bsf:v', 'hevc_mp4toannexb,hevc_metadata=aud=insert', '-f', 'hevc', `pipe:${PREVIEW_PIPES.video}`]
    case 'fmp4':
      // A fragment for each picture (a fragment may not be shorter than one), each keyframe
      // starting one, so a media element can show every picture as it comes. empty_moov writes
      // the init segment first, without waiting for the end.
      return ['-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1', `pipe:${PREVIEW_PIPES.video}`]
    case 'jpeg':
      // NUT holds any codec as it is, H.265 too, and needs no filter that knows the codec.
      return ['-f', 'nut', `pipe:${PREVIEW_PIPES.video}`]
  }
}

/**
 * The second FFmpeg of the `jpeg` format: decodes the first one's video, whatever it is, into JPEG
 * pictures, at most ten a second and 640 pixels wide, as multipart JPEG on stdout. Its own
 * messages are errors only: the stream lines the page shows are the first FFmpeg's.
 */
export function pictureArgs(): Array<string> {
  return [
    '-hide_banner',
    '-loglevel',
    'level+error',
    '-nostats',
    // NUT's header says what the video is; reading on to find out only delays the first picture.
    '-probesize',
    '4096',
    '-analyzeduration',
    '0',
    // Each picture as soon as it is decoded, not a few later as the decoder's threads would.
    '-flags',
    'low_delay',
    '-f',
    'nut',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    // Full range: the MJPEG encoder takes nothing else from every source.
    '-filter:v',
    `fps=${PREVIEW_PICTURES.fps},scale='min(${PREVIEW_PICTURES.width},iw)':-2,format=yuvj420p`,
    '-codec:v',
    'mjpeg',
    '-q:v',
    '5',
    // One thread: more would each hold a picture back.
    '-threads',
    '1',
    '-f',
    'mpjpeg',
    'pipe:1',
  ]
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
  // A player that takes JPEG pictures decodes nothing: its sound comes as PCM.
  const pcmOnly = options.format === 'jpeg'
  if (options.mode === 'homekit') {
    const live = liveVideo(videoConfig, PREVIEW_SIMULATIONS[options.simulate])
    video = { vcodec: live.vcodec, width: live.width, height: live.height, fps: live.fps, bitrate: live.bitrate }
    args.push(...live.args, ...previewVideoOutput(options.format))
    if (videoConfig.audio) {
      // HomeKit takes the one codec the plugin offers it; see StreamingDelegate.
      const opus = useOpus(videoConfig.acodec)
      args.push(...liveAudio(videoConfig, { codec: opus ? 'opus' : 'aac-eld', sampleRate: opus ? 24 : 16, bitrate: 24, channels: 1 }))
      if (opus && !pcmOnly) {
        args.push(...soundPacketsOutput())
        sound = { packets: 'opus', pcm: false }
      } else {
        // Browsers cannot decode AAC-ELD. The encoder still runs, as for HomeKit, and the page
        // hears the same sound as PCM; so does a page that decodes no sound.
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
    if (videoConfig.audio && pcmOnly) {
      args.push(...pcmOutput(videoConfig))
      sound = { pcm: true }
    } else if (videoConfig.audio) {
      // Both: the server forwards the packets when the browser can decode the camera's codec, and
      // the PCM when it cannot.
      args.push(...soundSelection(videoConfig), '-codec:a', 'copy', ...soundPacketsOutput(), ...pcmOutput(videoConfig))
      sound = { packets: 'source', pcm: true }
    }
  }
  args.push('-hide_banner', '-loglevel', 'level+info', '-nostats', '-progress', `pipe:${PREVIEW_PIPES.progress}`)
  return { args, ...(options.format === 'jpeg' ? { pictures: pictureArgs() } : {}), video, sound }
}
