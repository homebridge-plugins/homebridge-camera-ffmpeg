/**
 * What the FFmpeg in use can do, where the FFmpeg versions people run differ in what the plugin
 * asks of them. `videoProcessor` may be any FFmpeg, such as the 4.4 of Ubuntu 22.04, or a script,
 * so this asks FFmpeg for its options once and never goes by its version number.
 *
 * What cannot be found out is left undefined, and the plugin then uses the arguments it would use
 * with the FFmpeg that comes with it.
 *
 * It must not import Homebridge.
 */
import { execFile, spawnSync } from 'node:child_process'

import { trackFfmpegQuestion } from '../ffmpegRunner.js'

export interface FfmpegCapabilities {
  /** `-fps_mode`, which FFmpeg 5.1 brought. */
  fpsMode?: boolean
  /** `-vsync`, which `-fps_mode` replaced, and which FFmpeg 9 no longer has. */
  vsync?: boolean
  /**
   * `-localaddr` for an SDP input, FFmpeg 5.0 and later: an RTP stream described on stdin is then
   * read on that address only, where it is otherwise read on every address of the computer.
   */
  sdpLocalAddress?: boolean
}

/** The arguments that ask FFmpeg for its options: its main options, and those of the SDP input. */
export const CAPABILITY_QUESTIONS: ReadonlyArray<ReadonlyArray<string>> = [
  ['-hide_banner', '-h', 'long'],
  ['-hide_banner', '-h', 'demuxer=sdp'],
]

/** What FFmpeg's answers to {@link CAPABILITY_QUESTIONS} say it can do. */
export function parseCapabilities(longHelp: string, sdpHelp: string): FfmpegCapabilities {
  const capabilities: FfmpegCapabilities = {}
  // Every FFmpeg lists -y among its main options; anything else did not answer as FFmpeg.
  if (/^-y\s/m.test(longHelp)) {
    capabilities.fpsMode = /^-fps_mode\b/m.test(longHelp)
    capabilities.vsync = /^-vsync\b/m.test(longHelp)
  }
  if (/^Demuxer sdp\b/m.test(sdpHelp)) {
    capabilities.sdpLocalAddress = /^\s+-localaddr\b/m.test(sdpHelp)
  } else if (/^Unknown format 'sdp'/m.test(sdpHelp)) {
    // An FFmpeg built without the SDP input cannot read a voice at all.
    capabilities.sdpLocalAddress = false
  }
  return capabilities
}

const probes = new Map<string, Promise<FfmpegCapabilities>>()
const known = new Map<string, FfmpegCapabilities>()

/**
 * One question, killed outright when it takes longer than `timeout`, as a program that does not
 * answer may not stop when asked to either, and when Homebridge shuts down or this process exits.
 */
function ask(path: string, args: ReadonlyArray<string>, timeout: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      trackFfmpegQuestion(execFile(path, [...args], { timeout, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
        resolve(error ? '' : String(stdout))
      }))
    } catch {
      resolve('')
    }
  })
}

/**
 * Asks the FFmpeg at `path` what it can do, once for each path: every later call gets the same
 * answer. Never rejects; an FFmpeg that does not answer has every capability undefined.
 */
export function ffmpegCapabilities(path: string, timeout = 10_000): Promise<FfmpegCapabilities> {
  let probe = probes.get(path)
  if (!probe) {
    probe = Promise.all(CAPABILITY_QUESTIONS.map(args => ask(path, args, timeout))).then(([longHelp, sdpHelp]) => {
      const capabilities = parseCapabilities(longHelp!, sdpHelp!)
      known.set(path, capabilities)
      return capabilities
    })
    probes.set(path, probe)
  }
  return probe
}

/**
 * What the FFmpeg at `path` can do, when it has already answered; otherwise asks it, for the next
 * call, and returns undefined.
 */
export function knownCapabilities(path: string): FfmpegCapabilities | undefined {
  const capabilities = known.get(path)
  if (!capabilities) {
    void ffmpegCapabilities(path)
  }
  return capabilities
}

/**
 * What the FFmpeg at `path` can do, waiting for its answer: for what Homebridge must know while it
 * sets up a camera, such as whether the camera has a speaker in HomeKit. Asks FFmpeg only when it
 * has not answered yet, which takes a few milliseconds; a program that does not answer the first
 * question in `timeout` is not asked the second.
 */
export function capabilitiesNow(path: string, timeout = 3000): FfmpegCapabilities {
  let capabilities = known.get(path)
  if (!capabilities) {
    const answers: Array<string> = []
    for (const args of CAPABILITY_QUESTIONS) {
      let answer = ''
      try {
        const result = spawnSync(path, [...args], { timeout, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8' })
        answer = result.status === 0 ? result.stdout : ''
      } catch {}
      if (!answer) {
        break
      }
      answers.push(answer)
    }
    capabilities = parseCapabilities(answers[0] ?? '', answers[1] ?? '')
    known.set(path, capabilities)
    if (!probes.has(path)) {
      probes.set(path, Promise.resolve(capabilities))
    }
  }
  return capabilities
}

/** Forgets every answer, for tests. */
export function forgetCapabilities(): void {
  probes.clear()
  known.clear()
}

/**
 * The option that has the snapshot feed write one picture for each keyframe it decodes, not one for
 * each frame of the stream's rate: `-fps_mode`, or `-vsync` for an FFmpeg older than 5.1.
 */
export function passthroughOption(capabilities: FfmpegCapabilities | undefined): '-fps_mode' | '-vsync' {
  return capabilities?.fpsMode === false && capabilities.vsync === true ? '-vsync' : '-fps_mode'
}

/** The start-up line for an FFmpeg the plugin uses differently than the one that comes with it, if any. */
export function capabilitiesNotice(capabilities: FfmpegCapabilities): string | undefined {
  if (passthroughOption(capabilities) === '-vsync') {
    return 'The FFmpeg in use has no -fps_mode, which came with FFmpeg 5.1, so the snapshot feed for the Homebridge UI\'s camera tiles uses -vsync passthrough in its place.'
  }
  return undefined
}
