/**
 * What FFmpeg's stream lines and progress blocks say, as plain data: the page shows it, so this
 * file imports nothing.
 */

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
