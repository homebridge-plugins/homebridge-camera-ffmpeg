/**
 * Keeps the draft in the browser tab's session storage, so that changes the user closed the page
 * on without saving can be picked up when the page opens again.
 *
 * The draft holds the cameras' passwords, so it goes nowhere else: session storage belongs to this
 * tab of the Homebridge UI and goes with it. A kept draft is only offered for the config it was
 * made from; once that config has changed, by SAVE or otherwise, the kept draft is dropped.
 */
import type { ConfigDraft } from '../../config/patch.js'

import { isChanged, resumeDraft } from '../../config/patch.js'

const KEY = 'camera-ffmpeg.draft'

/** How long the page waits after a change before it keeps the draft. */
export const KEEP_DELAY_MS = 1000

interface KeptDraft {
  version: 1
  /** When it was kept, in milliseconds since 1970. */
  savedAt: number
  original: unknown
  blocks: unknown
  /** JSON has no undefined; null stands for a new camera. */
  cameraOrigins: Array<number | null>
}

export interface Offer {
  savedAt: number
  draft: ConfigDraft
}

/** Session storage, or nothing where the browser refuses the page its storage. */
export function sessionStore(): Storage | undefined {
  try {
    return globalThis.sessionStorage ?? undefined
  } catch {
    return undefined
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * The draft kept for the config just loaded, if there is one to offer. A kept draft that does
 * not fit the config, or makes no change to it, is dropped.
 */
export function takeOffer(storage: Storage | undefined, loaded: unknown): Offer | undefined {
  let kept: Partial<KeptDraft> | undefined
  let text: string | null | undefined
  try {
    text = storage?.getItem(KEY)
    kept = text ? JSON.parse(text) as Partial<KeptDraft> : undefined
  } catch {}
  if (!text) {
    return undefined
  }
  const draft = kept?.version === 1 && typeof kept.savedAt === 'number' && same(kept.original, loaded)
    ? resumeDraft(loaded, kept.blocks, kept.cameraOrigins)
    : undefined
  if (!kept || !draft || !isChanged(draft)) {
    forget(storage)
    return undefined
  }
  return { savedAt: kept.savedAt!, draft }
}

/** Keeps a draft with changes, and forgets the kept one when the draft has none. */
export function keep(storage: Storage | undefined, draft: ConfigDraft, now = Date.now()): void {
  if (!isChanged(draft)) {
    forget(storage)
    return
  }
  const kept: KeptDraft = {
    version: 1,
    savedAt: now,
    original: draft.original,
    blocks: draft.blocks,
    cameraOrigins: draft.cameraOrigins.map(origin => origin ?? null),
  }
  try {
    storage?.setItem(KEY, JSON.stringify(kept))
  } catch {
    // Full, or refused: the draft is simply not kept.
  }
}

export function forget(storage: Storage | undefined): void {
  try {
    storage?.removeItem(KEY)
  } catch {}
}
