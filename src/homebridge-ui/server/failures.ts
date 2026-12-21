/**
 * Says why a preview failed, from what FFmpeg wrote last. The page turns the kind into a sentence
 * and an action; the line it shows is FFmpeg's own, with passwords already hidden.
 */
import type { FailureKind, PreviewFailure, PreviewMode } from '../protocol.js'

import { stripLogPrefix } from '../../ffmpeg/probe.js'
import { redactCredentials } from '../../logger.js'

export interface FailureContext {
  /** The camera's source, as in its config. */
  source: string
  ffmpegPath: string
  mode: PreviewMode
  /** Whether the camera's audio is on. */
  audio: boolean
}

export interface ClassifiedFailure {
  kind: FailureKind
  /** The line of FFmpeg's output that says it best. */
  line?: string
  /** The camera's address, as host:port. */
  host?: string
  /** The encoder FFmpeg does not have. */
  encoder?: string
  /** The codec the camera sends, when it is not H.264. */
  codec?: string
  /** The FFmpeg that could not be started. */
  path?: string
}

interface Rule {
  kind: FailureKind
  pattern: RegExp
}

// In order: the first rule that matches any error line decides. Specific answers come first: an
// RTSP camera that refuses a password also ends with "Invalid data found when processing input".
const RULES: Array<Rule> = [
  { kind: 'encoder', pattern: /Unknown encoder '([^']+)'/ },
  // Video copied as it comes meets the preview's H.264 bitstream filters first, whichever they are.
  { kind: 'h265', pattern: /Codec 'hevc' \(\d+\) is not supported by the bitstream filter/ },
  { kind: 'not-h264', pattern: /Codec '([^']+)' \(\d+\) is not supported by the bitstream filter/ },
  { kind: 'auth', pattern: /\b401 Unauthorized|authorization failed|\b403 Forbidden/i },
  { kind: 'not-found', pattern: /\b404 Not Found|No such file or directory/i },
  { kind: 'busy', pattern: /\b453 Not Enough Bandwidth|\b503 Service Unavailable|5XX Server Error|Too many connections/i },
  { kind: 'unreachable', pattern: /Connection refused|No route to host|Network is unreachable|Host is down|timed out|Failed to resolve hostname|Name or service not known|nodename nor servname|Could not resolve/i },
  { kind: 'no-sound', pattern: /^\[out#[1-9]\d*\/.*Output file does not contain any stream|Stream map '\d+:a[^']*' matches no streams/ },
  { kind: 'unreadable', pattern: /Invalid data found when processing input|could not find codec parameters|incorrect codec parameters|dimensions not set|Output file does not contain any stream/i },
]

const DEFAULT_PORTS: Record<string, string> = { 'rtsp:': '554', 'rtsps:': '322', 'http:': '80', 'https:': '443', 'rtmp:': '1935' }

/** The host and port of the first URL in a source, without user name or password. */
export function sourceHost(source: string): string | undefined {
  const match = /\b[a-z][\w+.-]*:\/\/\S+/i.exec(source)
  if (!match) {
    return undefined
  }
  try {
    const url = new URL(match[0])
    if (!url.hostname) {
      return undefined
    }
    const port = url.port || DEFAULT_PORTS[url.protocol]
    return port ? `${url.hostname}:${port}` : url.hostname
  } catch {
    return undefined
  }
}

/** Lines FFmpeg wrote as errors; untagged lines count too, as a videoProcessor script may write them. */
function errorLines(output: Array<string>): Array<string> {
  return output.filter(line => !/^(?:\[[^\]]* @ 0x[\da-f]+\] )?\[(?:info|verbose|debug|trace|warning)\]/i.test(line))
}

function show(line: string): string {
  return redactCredentials(stripLogPrefix(line)).trim()
}

export function classifyFailure(failure: PreviewFailure, context: FailureContext): ClassifiedFailure {
  const host = sourceHost(context.source)
  const lines = errorLines(failure.output)
  const lastLine = lines.at(-1) ?? failure.output.at(-1)
  const last = lastLine === undefined ? {} : { line: show(lastLine) }

  if (failure.exit?.error) {
    return /ENOENT|EACCES/.test(failure.exit.error)
      ? { kind: 'ffmpeg-missing', line: redactCredentials(failure.exit.error), path: context.ffmpegPath }
      : { kind: 'unknown', line: redactCredentials(failure.exit.error) }
  }
  if (failure.noPicture) {
    return failure.noPicture.connected ? { kind: 'no-picture', ...last } : { kind: 'unreachable', ...(host ? { host } : {}), ...last }
  }
  for (const rule of RULES) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const match = rule.pattern.exec(lines[i]!)
      if (!match || (rule.kind === 'no-sound' && !context.audio)) {
        continue
      }
      const found: ClassifiedFailure = { kind: rule.kind, line: show(lines[i]!) }
      if (rule.kind === 'encoder') {
        found.encoder = match[1]
      } else if (rule.kind === 'not-h264') {
        found.codec = match[1]
      } else if (rule.kind === 'unreachable' && host) {
        found.host = host
      }
      return found
    }
  }
  return { kind: 'unknown', ...last }
}
