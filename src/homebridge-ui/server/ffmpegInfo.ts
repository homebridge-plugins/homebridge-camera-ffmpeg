/**
 * The version and encoders of the FFmpeg Plugin Settings names: the draft's videoProcessor, or the
 * one that comes with the plugin. The settings page belongs to a Homebridge UI administrator, who
 * can run commands in its terminal anyway; still, the path only ever gets `-version` and
 * `-encoders`, without a shell, and a request is made when the path is settled, not per key.
 */
import type { FfmpegFacts } from '../../ffmpeg/probe.js'
import type { FfmpegInfoAnswer, FfmpegInfoBody } from '../protocol.js'

/** Longer is not a path anyone types. */
const MAX_PATH = 1024

export interface FfmpegInfoOptions {
  /** The FFmpeg that comes with the plugin. */
  bundled: string
  probe: (path: string) => Promise<FfmpegFacts>
}

/** Answers for one settings window; an FFmpeg that answered once is not asked again. */
export class FfmpegInfoService {
  private readonly known = new Map<string, Promise<FfmpegInfoAnswer>>()

  constructor(private readonly options: FfmpegInfoOptions) {}

  info(body: unknown): Promise<FfmpegInfoAnswer> {
    const given = (body as FfmpegInfoBody | undefined)?.path
    const typed = typeof given === 'string' && given.length <= MAX_PATH ? given.trim() : ''
    const path = typed || this.options.bundled
    const bundled = typed === ''
    let answer = this.known.get(path)
    if (!answer) {
      answer = this.ask(path, bundled)
      this.known.set(path, answer)
      // A path that did not answer may be installed in a moment: ask again next time.
      void answer.then((settled) => {
        if (!settled.ok) {
          this.known.delete(path)
        }
      })
    }
    return answer.then(settled => ({ ...settled, bundled }))
  }

  private async ask(path: string, bundled: boolean): Promise<FfmpegInfoAnswer> {
    const facts = await this.options.probe(path)
    if (!facts.version && !facts.encoders) {
      return { ok: false, path, bundled }
    }
    return { ok: true, path, bundled, ...(facts.version ? { version: facts.version } : {}), encoders: facts.encoders ?? [] }
  }
}
