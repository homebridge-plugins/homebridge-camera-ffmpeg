/**
 * Reads what FFmpeg says about itself and about the streams it opens: its version, the encoders it
 * was built with, the stream lines it writes on stderr for each input and output, and the blocks
 * `-progress` writes. Everything here parses text, except {@link probeFfmpeg}, which asks FFmpeg.
 *
 * Used by the settings page's server (the preview's stats) and by the plugin (the runtime facts).
 * It must not import Homebridge.
 */
import { execFile } from 'node:child_process'

export type StreamKind = 'video' | 'audio' | 'subtitle' | 'data' | 'attachment'

/** One `Stream #0:1: Audio: aac (LC), 16000 Hz, mono, …` line. */
export interface StreamLine {
  direction: 'input' | 'output'
  /** The input or output number: the 0 of `#0:1`. */
  file: number
  /** The stream number within it: the 1 of `#0:1`. */
  stream: number
  kind: StreamKind
  /** FFmpeg's name for the codec: `h264`, `hevc`, `aac`, `opus`, `pcm_mulaw`… */
  codec: string
  /** The profile FFmpeg names after the codec: `High`, `Main`, `LC`, `ELD`… */
  profile?: string
  width?: number
  height?: number
  fps?: number
  sampleRate?: number
  channels?: number
  /** In kbit/s, when FFmpeg knows it. */
  bitrate?: number
}

/** One `Stream #0:0 -> #1:0 (h264 (native) -> h264 (libx264))` line of the stream mapping. */
export interface StreamMapping {
  input: { file: number, stream: number }
  output: { file: number, stream: number }
  /** The stream is passed through: `(copy)`. */
  copy: boolean
  /** The encoder that makes the output stream, when it is not passed through. */
  encoder?: string
}

export interface StreamReport {
  /** The container FFmpeg found for each input, by input number: `rtsp`, `mov,mp4,…`. */
  inputFormats: Array<string>
  streams: Array<StreamLine>
  mappings: Array<StreamMapping>
}

/**
 * Removes what `-loglevel level+info` and FFmpeg's components put in front of a line:
 * `[vist#0:0/h264 @ 0x7b32c1c480] [warning] …` becomes `…`.
 */
export function stripLogPrefix(line: string): string {
  return line.replace(/^(?:\[[^\]]* @ 0x[\da-f]+\] )?(?:\[(?:quiet|panic|fatal|error|warning|info|verbose|debug|trace)\] )?/i, '')
}

/** Splits at commas outside parentheses and brackets: `a (b, c), d` is `a (b, c)` and `d`. */
function splitTopLevel(text: string): Array<string> {
  const parts: Array<string> = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '(' || char === '[') {
      depth += 1
    } else if ((char === ')' || char === ']') && depth > 0) {
      depth -= 1
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

const CHANNEL_LAYOUTS: Record<string, number> = { 'mono': 1, 'stereo': 2, '2.1': 3, '3.0': 3, 'quad': 4, '4.0': 4, '5.0': 5, '5.1': 6, '6.1': 7, '7.1': 8 }

function parseStreamLine(direction: StreamLine['direction'], line: string): StreamLine | undefined {
  const match = /^Stream #(\d+):(\d+)(?:\[0x[\da-f]+\])?(?:\([^)]*\))?: (Video|Audio|Subtitle|Data|Attachment): (.*)$/i.exec(line)
  if (!match) {
    return undefined
  }
  const [codecPart = '', ...parts] = splitTopLevel(match[4]!)
  const codec = /^\S+/.exec(codecPart)?.[0] ?? ''
  // The first group after the codec is its profile, unless it is the codec tag: (avc1 / 0x31637661)
  const profile = /^\S+ \(([^()]+)\)/.exec(codecPart)?.[1]
  const result: StreamLine = {
    direction,
    file: Number(match[1]),
    stream: Number(match[2]),
    kind: match[3]!.toLowerCase() as StreamKind,
    codec,
  }
  if (profile && !profile.includes(' / ')) {
    result.profile = profile
  }
  for (const part of parts) {
    const size = /^(\d+)x(\d+)\b/.exec(part)
    const fps = /^(\d+(?:\.\d+)?)(k?) fps$/.exec(part)
    const rate = /^(\d+) Hz$/.exec(part)
    const bitrate = /^(\d+) kb\/s\b/.exec(part)
    const channels = /^(\d+) channels\b/.exec(part)
    if (size) {
      result.width = Number(size[1])
      result.height = Number(size[2])
    } else if (fps) {
      result.fps = Number(fps[1]) * (fps[2] ? 1000 : 1)
    } else if (rate) {
      result.sampleRate = Number(rate[1])
    } else if (bitrate) {
      result.bitrate = Number(bitrate[1])
    } else if (channels) {
      result.channels = Number(channels[1])
    } else if (result.kind === 'audio' && result.channels === undefined) {
      const layout = /^[\w.]+/.exec(part)?.[0]
      if (layout && CHANNEL_LAYOUTS[layout]) {
        result.channels = CHANNEL_LAYOUTS[layout]
      }
    }
  }
  return result
}

function parseMapping(line: string): StreamMapping | undefined {
  const match = /^Stream #(\d+):(\d+) -> #(\d+):(\d+) \((.*)\)$/.exec(line)
  if (!match) {
    return undefined
  }
  const how = match[5]!
  const mapping: StreamMapping = {
    input: { file: Number(match[1]), stream: Number(match[2]) },
    output: { file: Number(match[3]), stream: Number(match[4]) },
    copy: how === 'copy',
  }
  // h264 (native) -> h264 (libx264): the encoder is in the last parentheses. FFmpeg's own encoder
  // of a codec is "native": aac (native) -> pcm_s16le (native).
  const encoder = /-> (\S+) \(([^()]+)\)$/.exec(how)
  if (!mapping.copy && encoder) {
    mapping.encoder = encoder[2] === 'native' ? encoder[1] : encoder[2]
  }
  return mapping
}

/**
 * Collects the stream lines from FFmpeg's stderr, line by line, as they arrive. Lines that are not
 * about streams are ignored, so all of stderr can go through it.
 */
export class StreamReportReader {
  readonly report: StreamReport = { inputFormats: [], streams: [], mappings: [] }
  private direction?: StreamLine['direction']
  private inMapping = false

  /** Reads one line; true when it added something to the report. */
  line(raw: string): boolean {
    const line = stripLogPrefix(raw).trim()
    const input = /^Input #(\d+), (.+?), from /.exec(line)
    if (input) {
      this.direction = 'input'
      this.inMapping = false
      this.report.inputFormats[Number(input[1])] = input[2]!
      return true
    }
    if (/^Output #\d+, /.test(line)) {
      this.direction = 'output'
      this.inMapping = false
      return false
    }
    if (line === 'Stream mapping:') {
      this.inMapping = true
      return false
    }
    if (this.inMapping) {
      const mapping = parseMapping(line)
      if (mapping) {
        this.report.mappings.push(mapping)
        return true
      }
      this.inMapping = false
    }
    if (this.direction) {
      const stream = parseStreamLine(this.direction, line)
      if (stream) {
        this.report.streams.push(stream)
        return true
      }
    }
    return false
  }
}

/** The stream lines in a whole stderr text. */
export function parseStreamReport(stderr: string): StreamReport {
  const reader = new StreamReportReader()
  for (const line of stderr.split(/\r?\n/)) {
    reader.line(line)
  }
  return reader.report
}

/** One block of `-progress` output. Values FFmpeg reports as `N/A` are left out. */
export interface Progress {
  frame?: number
  fps?: number
  /** In kbit/s. */
  bitrate?: number
  totalSize?: number
  outTimeUs?: number
  dupFrames?: number
  dropFrames?: number
  /** How fast FFmpeg works compared with the input: 1 is real time. */
  speed?: number
  /** False on the last block, when FFmpeg is done. */
  continuing: boolean
}

function numberOf(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined
  }
  const number = Number.parseFloat(value)
  return Number.isFinite(number) ? number : undefined
}

/**
 * Turns `-progress` output into blocks. FFmpeg writes `key=value` lines and ends each block with
 * `progress=continue`, or `progress=end` for the last.
 */
export class ProgressReader {
  private values = new Map<string, string>()

  /** Reads one line; returns the block it completes, if it completes one. */
  line(raw: string): Progress | undefined {
    const equals = raw.indexOf('=')
    if (equals < 0) {
      return undefined
    }
    const key = raw.slice(0, equals).trim()
    const value = raw.slice(equals + 1).trim()
    if (key !== 'progress') {
      this.values.set(key, value)
      return undefined
    }
    const values = this.values
    this.values = new Map()
    const progress: Progress = { continuing: value !== 'end' }
    const fields: Array<[keyof Progress, string]> = [
      ['frame', 'frame'],
      ['fps', 'fps'],
      ['bitrate', 'bitrate'],
      ['totalSize', 'total_size'],
      ['outTimeUs', 'out_time_us'],
      ['dupFrames', 'dup_frames'],
      ['dropFrames', 'drop_frames'],
      ['speed', 'speed'],
    ]
    for (const [field, key] of fields) {
      const number = numberOf(values.get(key))
      if (number !== undefined) {
        (progress as unknown as Record<string, number>)[field] = number
      }
    }
    return progress
  }
}

/** The version from `ffmpeg -version`: `8.0-homebridge-darwin-arm64`, `n7.1`, `2025-01-20-git-…`. */
export function parseVersion(text: string): string | undefined {
  return /^ffmpeg version (\S+)/m.exec(text)?.[1]
}

/** The video and audio encoders in `ffmpeg -encoders`, by name. */
export function parseEncoders(text: string): Array<string> {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => /^\s*-+\s*$/.test(line))
  if (start < 0) {
    return []
  }
  const encoders: Array<string> = []
  for (const line of lines.slice(start + 1)) {
    const match = /^ [VA][.\w]{5} (\S+)/.exec(line)
    if (match) {
      encoders.push(match[1]!)
    }
  }
  return encoders
}

export interface FfmpegFacts {
  version?: string
  encoders?: Array<string>
}

function run(path: string, args: Array<string>, timeout: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(path, args, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      resolve(error ? '' : String(stdout))
    })
  })
}

/**
 * Asks FFmpeg for its version and encoders. Never rejects: what cannot be found out is left out,
 * such as everything when FFmpeg is not at that path.
 */
export async function probeFfmpeg(path: string, timeout = 10_000): Promise<FfmpegFacts> {
  const [versionText, encodersText] = await Promise.all([
    run(path, ['-hide_banner', '-version'], timeout),
    run(path, ['-hide_banner', '-encoders'], timeout),
  ])
  const facts: FfmpegFacts = {}
  const version = parseVersion(versionText)
  if (version) {
    facts.version = version
  }
  const encoders = parseEncoders(encodersText)
  if (encoders.length > 0) {
    facts.encoders = encoders
  }
  return facts
}
