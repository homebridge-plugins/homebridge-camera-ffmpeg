/**
 * The ways the page can play a preview, best first. When a preview starts, each one's probe runs
 * in turn and the first that passes plays; if it then fails to load or to decode, the next one
 * takes over. A later player goes into the list where it belongs, with its own probe and the
 * stream format it asks the server for, and nothing else changes. The last, the Compatibility
 * view, is a fallback only: it plays when the players before it cannot.
 *
 * Probes look at this page in this browser now: their answers are kept for this page only, never
 * stored, so a browser or Homebridge UI that gains a feature uses it on the next visit.
 */
import type { PreviewStreamFormat } from '../../protocol.js'
import type { DecoderKind } from './workerProtocol.js'

export type PlayerName = 'hardware' | 'browser' | 'compat'

export interface PlayerEntry {
  name: PlayerName
  /** The video format this player asks the server for. */
  stream: PreviewStreamFormat
  /** The decoder the Worker runs, for the players that decode H.264 in one. */
  decoder?: DecoderKind
  /** Plays only when the players before it cannot, never as the stream's own choice. */
  fallbackOnly?: boolean
  /** Whether this page can use the player. It must fetch nothing: it runs before START PREVIEW. */
  probe: () => Promise<boolean>
}

export const PLAYERS: ReadonlyArray<PlayerEntry> = [
  {
    // The browser's own decoder, often in hardware: only for a secure page (HTTPS, or localhost).
    name: 'hardware',
    stream: 'h264',
    decoder: 'native',
    probe: async () => globalThis.isSecureContext === true
      && typeof VideoDecoder !== 'undefined'
      && (await VideoDecoder.isConfigSupported({ codec: 'avc1.42e01f' })).supported === true,
  },
  {
    // libav.js in WebAssembly, behind the same API: plain HTTP, which is how most people open the
    // Homebridge UI. Whether it loads is known only once it has, after START PREVIEW.
    name: 'browser',
    stream: 'h264',
    decoder: 'wasm',
    probe: async () => typeof Worker !== 'undefined' && typeof WebAssembly === 'object',
  },
  {
    // Pictures FFmpeg makes, about ten a second, and the sound as PCM: no decoder, no Worker.
    name: 'compat',
    stream: 'jpeg',
    fallbackOnly: true,
    probe: async () => typeof createImageBitmap === 'function' || typeof Image === 'function',
  },
]

const answers = new Map<PlayerEntry, Promise<boolean>>()

/** The players this page can use, best first. */
export async function usablePlayers(players: ReadonlyArray<PlayerEntry> = PLAYERS): Promise<Array<PlayerEntry>> {
  const usable: Array<PlayerEntry> = []
  for (const player of players) {
    if (!answers.has(player)) {
      answers.set(player, player.probe().catch(() => false))
    }
    if (await answers.get(player)) {
      usable.push(player)
    }
  }
  return usable
}
