/**
 * The FFmpeg command lines for live views and snapshots, built from a camera's videoConfig.
 *
 * Everything here is a pure function, so the settings UI's server can build the same command lines
 * as the plugin without loading Homebridge. Keep it that way: from the plugin's other modules only
 * type imports, which TypeScript removes.
 */
import type { ResolutionInfo, VideoConfig } from '../settings.js'
import type { StillAddress } from './stillAddress.js'

import { splitArgs } from './splitArgs.js'
import { PLAIN_ADDRESS, stillAddress } from './stillAddress.js'

export { splitArgs }

export type HardwareFrames = 'vaapi' | 'qsv'

/** The audio codecs HomeKit asks a live view for. */
export type LiveAudioCodec = 'opus' | 'aac-eld'

// Filters that need frames in GPU memory, which software decoding and encoding cannot give them.
const HARDWARE_FILTER = /hwupload|hwmap|hwdownload|_vaapi|_qsv|vpp_|_cuda|_npp|_opencl|_vulkan/

/**
 * Whether live audio uses Opus instead of AAC-ELD. FFmpeg builds without libfdk_aac, such as most
 * Linux distributions' own, cannot encode AAC-ELD, but they have libopus.
 */
export function useOpus(acodec?: string): boolean {
  return acodec === 'libopus' || acodec === 'opus'
}

/**
 * The kind of GPU frames a hardware encoder takes, such as vaapi for h264_vaapi, or undefined for an
 * encoder that takes frames in system memory.
 */
export function hardwareFrames(vcodec: string): HardwareFrames | undefined {
  const match = /_(vaapi|qsv)$/.exec(vcodec)
  return match ? match[1] as HardwareFrames : undefined
}

/**
 * FFmpeg expressions for a size within width x height (0 for no limit) that keeps the aspect ratio,
 * never enlarges, and is even, as H.264 needs.
 */
export function boundedSizeExpressions(width: number, height: number): { width: string, height: string } {
  let factor = '1'
  if (width > 0) {
    factor = `min(${factor},${width}/iw)`
  }
  if (height > 0) {
    factor = `min(${factor},${height}/ih)`
  }
  return { width: `trunc(iw*${factor}/2)*2`, height: `trunc(ih*${factor}/2)*2` }
}

/**
 * The user's source with options for its first input placed before that input's -i. The source
 * stays at the start of the command line, because a videoProcessor script may read its first
 * argument, as the Raspberry Pi libcamera example does. A source without -i gets none of them.
 */
export function withInputOptions(sourceArgs: Array<string>, options: Array<string>): Array<string> {
  const input = sourceArgs.indexOf('-i')
  return input < 0 ? sourceArgs : [...sourceArgs.slice(0, input), ...options, ...sourceArgs.slice(input)]
}

/**
 * The user's videoFilter for a picture decoded and encoded in software, as for snapshots and
 * recordings: without 'none', and empty when it holds GPU filters, which would fail there.
 */
export function softwareVideoFilters(videoFilter?: string): string {
  const filters = (videoFilter ?? '').split(',').filter(filter => filter.length > 0 && filter !== 'none').join(',')
  return HARDWARE_FILTER.test(filters) ? '' : filters
}

/**
 * The size and filters for a picture HomeKit asked for. A live view keeps within the camera's
 * maximum size; a snapshot does not.
 */
export function resolution(videoConfig: VideoConfig, request: { width: number, height: number }, isSnapshot: boolean, hardware?: HardwareFrames): ResolutionInfo {
  const resInfo: ResolutionInfo = {
    width: request.width,
    height: request.height,
  }
  if (!isSnapshot) {
    if (videoConfig.maxWidth !== undefined
      && (videoConfig.forceMax || request.width > videoConfig.maxWidth)) {
      resInfo.width = videoConfig.maxWidth
    }
    if (videoConfig.maxHeight !== undefined
      && (videoConfig.forceMax || request.height > videoConfig.maxHeight)) {
      resInfo.height = videoConfig.maxHeight
    }
  }

  const filters: Array<string> = videoConfig.videoFilter?.split(',') || []
  const noneFilter = filters.indexOf('none')
  if (noneFilter >= 0) {
    filters.splice(noneFilter, 1)
  }
  // Snapshots are decoded and encoded in software.
  resInfo.snapFilter = softwareVideoFilters(videoConfig.videoFilter)
  if (noneFilter < 0 && hardware) {
    // Hardware encoders take frames in GPU memory: upload them, which passes through frames that a
    // hardware decoder left there, then scale on the GPU. The aspect ratio is kept in the size
    // expressions, since not every FFmpeg version has force_original_aspect_ratio for these filters.
    filters.push(`format=nv12|${hardware}`, hardware === 'qsv' ? 'hwupload=extra_hw_frames=64' : 'hwupload')
    if (resInfo.width > 0 || resInfo.height > 0) {
      const size = boundedSizeExpressions(resInfo.width, resInfo.height)
      filters.push(`scale_${hardware}=w='${size.width}':h='${size.height}'`)
    }
  } else if ((noneFilter < 0) && (resInfo.width > 0 || resInfo.height > 0)) {
    resInfo.resizeFilter = `scale=${resInfo.width > 0 ? `'min(${resInfo.width},iw)'` : 'iw'}:${resInfo.height > 0 ? `'min(${resInfo.height},ih)'` : 'ih'
    }:force_original_aspect_ratio=decrease`
    filters.push(resInfo.resizeFilter)
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2') // Force to fit encoder restrictions
  }

  if (filters.length > 0) {
    resInfo.videoFilter = filters.join(',')
  }

  return resInfo
}

/** What HomeKit asks of a live view's video. */
export interface LiveVideoRequest {
  width: number
  height: number
  fps: number
  /** In kbit/s. */
  maxBitrate: number
}

/** A live view's video as it will be sent; 0 means the camera's own value. */
export interface LiveVideo {
  vcodec: string
  hardware?: HardwareFrames
  width: number
  height: number
  fps: number
  /** In kbit/s; 0 leaves it to the encoder. */
  bitrate: number
  /** The camera source and the video encoder, without an output. */
  args: Array<string>
}

/**
 * How often an encoded live view gets a keyframe, in seconds, unless the user set encoderOptions.
 * The plugin cannot answer a viewer's request for a keyframe, so after a lost packet the picture
 * waits for the next one, which is about 8 seconds away with libx264's own default.
 */
export const LIVE_KEYFRAME_SECONDS = 2

/** The source and video encoder of a live view, within the camera's limits. */
export function liveVideo(videoConfig: VideoConfig, request: LiveVideoRequest): LiveVideo {
  const vcodec = videoConfig.vcodec || 'libx264'
  const hardware = hardwareFrames(vcodec)
  let encoderOptions = videoConfig.encoderOptions
  if (!encoderOptions && vcodec === 'libx264') {
    encoderOptions = '-preset ultrafast -tune zerolatency'
  } else if (!encoderOptions && hardware) {
    // No B-frames, like libx264 with the options above: they only add delay to a live view.
    encoderOptions = '-bf 0'
  }

  const size = resolution(videoConfig, request, false, hardware)

  let fps = (videoConfig.maxFPS !== undefined
    && (videoConfig.forceMax || request.fps > videoConfig.maxFPS))
    ? videoConfig.maxFPS
    : request.fps
  let bitrate = (videoConfig.maxBitrate !== undefined
    && (videoConfig.forceMax || request.maxBitrate > videoConfig.maxBitrate))
    ? videoConfig.maxBitrate
    : request.maxBitrate

  if (vcodec === 'copy') {
    size.width = 0
    size.height = 0
    size.videoFilter = undefined
    fps = 0
    bitrate = 0
  }

  // Each argument is one array element. Only the strings users write as command lines are split.
  const args: Array<string> = [...splitArgs(videoConfig.source)]
  args.push(...(videoConfig.mapvideo ? ['-map', videoConfig.mapvideo] : ['-an', '-sn', '-dn']), '-codec:v', vcodec)
  if (hardware) {
    // The filters hand the encoder frames in GPU memory; a software pixel format would undo that.
    args.push(...(fps > 0 ? ['-r', `${fps}`] : []))
  } else {
    args.push('-pix_fmt', 'yuv420p', '-color_range', 'mpeg', ...(fps > 0 ? ['-r', `${fps}`] : []), '-f', 'rawvideo')
  }
  args.push(...splitArgs(encoderOptions))
  if (!videoConfig.encoderOptions && vcodec !== 'copy' && fps > 0) {
    args.push('-g', `${Math.max(1, Math.round(fps * LIVE_KEYFRAME_SECONDS))}`)
  }
  if (size.videoFilter) {
    args.push('-filter:v', size.videoFilter)
  }
  if (bitrate > 0) {
    args.push('-b:v', `${bitrate}k`)
  }

  return { vcodec, hardware, width: size.width, height: size.height, fps, bitrate, args }
}

/** What HomeKit asks of a live view's audio. */
export interface LiveAudioRequest {
  codec: LiveAudioCodec
  /** In kHz. */
  sampleRate: number
  /** In kbit/s. */
  bitrate: number
  channels: number
}

/** The audio encoder of a live view, without an output. */
export function liveAudio(videoConfig: VideoConfig, request: LiveAudioRequest): Array<string> {
  return [
    ...(videoConfig.mapaudio ? ['-map', videoConfig.mapaudio] : ['-vn', '-sn', '-dn']),
    ...(request.codec === 'opus'
      ? ['-codec:a', 'libopus', '-application', 'lowdelay']
      : ['-codec:a', 'libfdk_aac', '-profile:a', 'aac_eld']),
    '-flags',
    '+global_header',
    '-f',
    'null',
    '-ar',
    `${request.sampleRate}k`,
    '-b:a',
    `${request.bitrate}k`,
    '-ac',
    `${request.channels}`,
  ]
}

/** Where a live view's video or audio goes: an SRTP stream to the HomeKit controller. */
export interface SrtpTarget {
  payloadType: number
  ssrc: number
  /** The SRTP key and salt, base64 encoded. */
  srtpParams: string
  address: string
  port: number
  packetSize: number
}

/** The largest packet of a live view's video when the camera sets none (`packetSize`). */
export const DEFAULT_VIDEO_PACKET_SIZE = 1316

/**
 * The largest packet of a live view's video: the camera's packetSize, or 1316, but never larger
 * than the MTU HomeKit asked for, such as 1228 over IPv6 or 1200 for the Homebridge UI's live view.
 */
export function videoPacketSize(packetSize: number | undefined, mtu: number | undefined): number {
  const size = packetSize || DEFAULT_VIDEO_PACKET_SIZE
  return typeof mtu === 'number' && Number.isFinite(mtu) && mtu > 0 ? Math.min(size, Math.floor(mtu)) : size
}

/** The output for one of a live view's streams, placed after its encoder. */
export function srtpOutput(target: SrtpTarget): Array<string> {
  return [
    '-payload_type',
    `${target.payloadType}`,
    '-ssrc',
    `${target.ssrc}`,
    '-f',
    'rtp',
    '-srtp_out_suite',
    'AES_CM_128_HMAC_SHA1_80',
    '-srtp_out_params',
    target.srtpParams,
    `srtp://${target.address}:${target.port}?rtcpport=${target.port}&pkt_size=${target.packetSize}`,
  ]
}

/** The end of a live view's command line: its log level, and progress on stdout. */
export function liveProgress(debug?: boolean): Array<string> {
  return ['-loglevel', `level${debug ? '+verbose' : ''}`, '-progress', 'pipe:1']
}

/** The Home app's microphone as FFmpeg's input: SRTP, described by an SDP on stdin. */
function returnInput(opus: boolean): Array<string> {
  return ['-protocol_whitelist', 'pipe,udp,rtp,file,crypto', '-f', 'sdp', '-c:a', opus ? 'libopus' : 'libfdk_aac', '-i', 'pipe:']
}

/**
 * The voice of a viewer of a camera in HomeKit's newer form, as FFmpeg reads it: SRTP from this
 * machine, Opus on payload type 110, described by {@link talkbackRtpSdp} on stdin. HAP-NodeJS hands
 * the plugin each packet, and the plugin encrypts it with a key of the talker's and sends it on,
 * so that FFmpeg drops whatever else is sent to its port. FFmpeg listens on 127.0.0.1 only, where
 * it would take packets from the whole network otherwise; and it waits for them however long the
 * viewer is quiet, where it would otherwise end after 10 seconds: a viewer sends only while it talks.
 */
export function talkbackRtpInput(): Array<string> {
  return ['-protocol_whitelist', 'pipe,udp,rtp,crypto', '-listen_timeout', '-1', '-localaddr', '127.0.0.1', '-f', 'sdp', '-c:a', 'libopus', '-i', 'pipe:']
}

/**
 * The description of the voice for {@link talkbackRtpInput}: SRTP to `port` on this machine, with
 * `srtpKey`, the master key and salt in base64 (see modern/srtp.ts). Opus counts time at 48 kHz;
 * one channel, as HomeKit sends it.
 */
export function talkbackRtpSdp(port: number, srtpKey: string): string {
  return 'v=0\r\n'
    + 'o=- 0 0 IN IP4 127.0.0.1\r\n'
    + 's=Talk\r\n'
    + 'c=IN IP4 127.0.0.1\r\n'
    + 't=0 0\r\n'
    + `m=audio ${port} RTP/AVP 110\r\n`
    + 'a=rtpmap:110 opus/48000/1\r\n'
    + `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${srtpKey}\r\n`
}

/**
 * Talking from the Home app: the audio comes in as SRTP described by an SDP on stdin, or as `input`
 * says, such as {@link talkbackRtpInput}.
 */
export function returnAudio(videoConfig: VideoConfig, opus: boolean, input: Array<string> = returnInput(opus)): Array<string> {
  return [
    '-hide_banner',
    ...input,
    ...splitArgs(videoConfig.returnAudioTarget),
    '-loglevel',
    `level${videoConfig.debugReturn ? '+verbose' : ''}`,
  ]
}

/** G.711 as a camera's speaker takes it: µ-law (PCMU) or A-law (PCMA). */
export type G711 = 'PCMA' | 'PCMU'

/**
 * G.711 for a camera the plugin talks to itself: 8 kHz mono, as raw bytes on stdout, each packet
 * written at once.
 */
export function g711Output(codec: G711): Array<string> {
  const law = codec === 'PCMA' ? 'alaw' : 'mulaw'
  return ['-c:a', `pcm_${law}`, '-ar', '8000', '-ac', '1', '-f', law, '-flush_packets', '1', 'pipe:1']
}

/**
 * Talking from the Home app through a camera the plugin talks to itself: see {@link g711Output}.
 * The audio comes in as for {@link returnAudio}.
 */
export function returnTalkback(opus: boolean, codec: G711, debug?: boolean, input: Array<string> = returnInput(opus)): Array<string> {
  return [
    '-hide_banner',
    '-nostats',
    '-loglevel',
    `level${debug ? '+verbose' : ''}`,
    ...input,
    ...g711Output(codec),
  ]
}

/** Play Test Tone: how long the beep lasts, and its pitch. */
export const TEST_TONE_SECONDS = 2
export const TEST_TONE_HZ = 880

/**
 * Play Test Tone: a beep, in place of the Home app's voice, out through the same returnAudioTarget
 * as {@link returnAudio}. It plays at its own speed, as a voice would arrive, at the 16 kHz mono of
 * the talk-back stream.
 */
export function testTone(videoConfig: VideoConfig): Array<string> {
  return [
    '-hide_banner',
    '-re',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${TEST_TONE_HZ}:sample_rate=16000:duration=${TEST_TONE_SECONDS}`,
    ...splitArgs(videoConfig.returnAudioTarget),
    '-loglevel',
    'level+warning',
  ]
}

/** Play Test Tone through a camera the plugin talks to itself: the beep, made at 8 kHz, in its G.711. */
export function testToneG711(codec: G711): Array<string> {
  return [
    '-hide_banner',
    '-re',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${TEST_TONE_HZ}:sample_rate=8000:duration=${TEST_TONE_SECONDS}`,
    ...g711Output(codec),
    '-loglevel',
    'level+warning',
  ]
}

/** The talk-back stream's description, for {@link returnAudio}. */
export interface ReturnAudioSession {
  opus: boolean
  ipv6: boolean
  address: string
  port: number
  /** The SRTP key and salt, base64 encoded. */
  srtpParams: string
  /** In kHz. */
  sampleRate: number
  channels: number
}

export function returnAudioSdp(session: ReturnAudioSession): string {
  const ipVer = session.ipv6 ? 'IP6' : 'IP4'
  return `v=0\r\n`
    + `o=- 0 0 IN ${ipVer} ${session.address}\r\n`
    + `s=Talk\r\n`
    + `c=IN ${ipVer} ${session.address}\r\n`
    + `t=0 0\r\n`
    + `m=audio ${session.port} RTP/AVP 110\r\n`
    + `b=AS:24\r\n${
      session.opus
        ? `a=rtpmap:110 opus/${session.sampleRate * 1000}/${session.channels}\r\n`
        + `a=rtcp-mux\r\n`
        : `a=rtpmap:110 MPEG4-GENERIC/16000/1\r\n`
          + `a=rtcp-mux\r\n` // FFmpeg ignores this, but might as well
          + `a=fmtp:110 `
          + `profile-level-id=1;mode=AAC-hbr;sizelength=13;indexlength=3;indexdeltalength=3; `
          + `config=F8F0212C00BC00\r\n`
    }a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${session.srtpParams}\r\n`
}

/**
 * The camera's own snapshot address: `stillImageSource` when it is a plain http or https address,
 * or FFmpeg's form of one that only reads one picture (see stillAddress.ts), which the plugin
 * downloads itself, signing in as the camera asks (see snapshotDownload.ts).
 */
export function stillImageAddress(videoConfig: VideoConfig): string | undefined {
  return stillAddress(videoConfig.stillImageSource)?.address
}

/**
 * Where a snapshot comes from: the camera's own address, which Node downloads, with the form it is
 * written in; or an FFmpeg input, `stillImageSource` in FFmpeg's form, or else the video, `source`.
 */
export function snapshotSource(videoConfig: VideoConfig): StillAddress | { ffmpegInput: string } {
  return stillAddress(videoConfig.stillImageSource) ?? { ffmpegInput: (videoConfig.stillImageSource?.trim() || videoConfig.source!).trim() }
}

/** One JPEG from the source, on stdout. */
export function snapshot(input: string, snapFilter?: string): Array<string> {
  // One decoder thread: FFmpeg would otherwise decode several frames to deliver one.
  return [
    ...withInputOptions(splitArgs(input), ['-threads', '1']),
    '-frames:v',
    '1',
    ...(snapFilter ? ['-filter:v', snapFilter] : []),
    '-f',
    'image2',
    '-',
    '-hide_banner',
    '-loglevel',
    'error',
  ]
}

/**
 * The filters for a snapshot taken from video the plugin already has, in one pass: the user's
 * software filters, then the size HomeKit asked for.
 */
export function snapshotFilters(resolution: ResolutionInfo): string | undefined {
  return [resolution.snapFilter, resolution.resizeFilter].filter(filter => !!filter).join(',') || undefined
}

/** The first picture of an MP4 on stdin, such as the prebuffer's newest keyframe, as a JPEG on stdout. */
export function keyframeSnapshot(filter?: string): Array<string> {
  // One decoder thread: FFmpeg would otherwise decode several frames to deliver one.
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-threads',
    '1',
    '-f',
    'mp4',
    '-i',
    'pipe:',
    '-an',
    '-frames:v',
    '1',
    ...(filter ? ['-filter:v', filter] : []),
    '-f',
    'image2',
    '-',
  ]
}

/**
 * Where the snapshot feed reads the camera: `stillImageSource` when it is video, as for every
 * snapshot, or else the small stream, `subSource`, or else `source`. A camera whose own snapshot
 * address is a plain `stillImageSource` feeds from its video, for while that address fails; the
 * snapshot service does the same for one in FFmpeg's form. Undefined when there is nothing to feed
 * from: a still image over HTTP in FFmpeg's form, which each snapshot fetches in one quick request,
 * or an input without -i, which a videoProcessor script picks itself.
 */
export function snapshotFeedInput(videoConfig: VideoConfig): string | undefined {
  const given = videoConfig.stillImageSource?.trim()
  const still = given && PLAIN_ADDRESS.test(given) ? undefined : given
  if (still && /(?:^|\s)https?:\/\//i.test(still)) {
    return undefined
  }
  const input = still || videoConfig.subSource?.trim() || videoConfig.source?.trim()
  return input && splitArgs(input).includes('-i') ? input : undefined
}

/**
 * The snapshot feed: each keyframe of the input as a JPEG on stdout, and nothing else decoded.
 * `passthrough` is the option that writes each decoded picture once: `-vsync` for an FFmpeg older
 * than 5.1, which has no `-fps_mode`.
 */
export function snapshotFeed(input: string, filter?: string, passthrough: '-fps_mode' | '-vsync' = '-fps_mode'): Array<string> {
  return [
    // Only the keyframes are decoded, as for FFmpeg motion detection, on one thread.
    ...withInputOptions(splitArgs(input), ['-skip_frame', 'nokey', '-threads', '1']),
    '-hide_banner',
    '-nostats',
    '-loglevel',
    'error',
    '-an',
    '-sn',
    '-dn',
    ...(filter ? ['-filter:v', filter] : []),
    // One JPEG for each keyframe, instead of each repeated at the stream's frame rate.
    passthrough,
    'passthrough',
    '-f',
    'image2pipe',
    '-c:v',
    'mjpeg',
    'pipe:1',
  ]
}

/** The bitrate of a tier's sound in HomeKit's newer camera form, in kbit/s: Opus, one channel. */
export const TIER_SOUND_KBPS = 24

/**
 * libopus's complexity for a tier's sound, of 0 to 10. With the FFmpeg that comes with the plugin,
 * a minute of mono sound at TIER_SOUND_KBPS, low delay, took 0.62 s of CPU at the default 10, 0.56 s
 * at 5 and 0.20 s at 4, on every tier with sound for as long as it runs.
 */
export const TIER_OPUS_COMPLEXITY = 4

/** One tier of HomeKit's newer camera form, made from the camera's own H.265, passed through. */
export interface CopyTierRequest {
  /** The camera's stream, as the config writes it. */
  input: string
  /** The video and the sound to take from it, as `mapvideo` and `mapaudio` say; the first of each without. */
  mapvideo?: string
  mapaudio?: string
  /** The stream's frame rate, which sets how long each fragment is. */
  fps: number
  /** Whether the tier carries the camera's sound, which is encoded to Opus. */
  sound: boolean
  debug?: boolean
}

/**
 * The output part of every tier's stream: fragmented MP4 on stdout, a fragment for each frame,
 * each stating when it was written, which for a live camera is when its pictures were taken.
 */
export function tierOutput(fps: number): Array<string> {
  return ['-f', 'mp4', '-movflags', 'empty_moov+default_base_moof', '-frag_duration', `${Math.max(1, Math.floor(1_000_000 / fps))}`, '-write_prft', 'wallclock', 'pipe:1']
}

/** A tier passed through from the camera: its H.265 as it is, and its sound as Opus, or none. */
export function copyTier(request: CopyTierRequest): Array<string> {
  return [
    ...splitArgs(request.input),
    '-hide_banner',
    '-nostats',
    '-loglevel',
    `level${request.debug ? '+verbose' : ''}`,
    '-map',
    request.mapvideo || '0:v:0',
    '-codec:v',
    'copy',
    // Without mapaudio, a camera that sends no sound gives a tier without it, which HomeKit takes.
    ...(request.sound
      // libopus has taken its complexity as -compression_level since well before FFmpeg 4.4.
      ? ['-map', request.mapaudio || '0:a:0?', '-codec:a', 'libopus', '-application', 'lowdelay', '-frame_duration', '20', '-compression_level', `${TIER_OPUS_COMPLEXITY}`, '-ar', '48000', '-ac', '1', '-b:a', `${TIER_SOUND_KBPS * 1000}`]
      : ['-an']),
    '-sn',
    '-dn',
    ...tierOutput(request.fps),
  ]
}

/**
 * A snapshot on stdin resized to stdout. The camera's own snapshot goes through it only for
 * `videoFilter`, with the filters and the size in one pass.
 */
export function resizeSnapshot(resizeFilter?: string): Array<string> {
  return ['-i', 'pipe:', '-frames:v', '1', ...(resizeFilter ? ['-filter:v', resizeFilter] : []), '-f', 'image2', '-']
}
