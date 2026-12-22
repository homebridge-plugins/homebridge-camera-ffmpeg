/**
 * What the page knows and changes: the config as loaded, the draft the user edits, and the
 * accessories Homebridge has cached for the plugin.
 *
 * The draft goes to the Homebridge UI, which keeps it for its SAVE button, a moment after each
 * change, and only while nothing in it needs putting right; SAVE is held back until then. Opening
 * the page and closing it again sends nothing, so `config.json` stays as it was.
 */
import type { ReadonlySignal } from '@preact/signals'

import type { ConfigDraft } from '../../config/patch.js'
import type { SaveProblem } from '../../config/saveCheck.js'
import type { UrlSource } from '../../config/sourceParser.js'
import type { CameraRow } from '../../config/summary.js'
import type { Offer } from './draftStorage.js'
import type { Host } from './host.js'

import { batch, computed, signal } from '@preact/signals'

import { adoptBlocks, cameraList, exportConfig, isChanged, loadConfig } from '../../config/patch.js'
import { saveProblems } from '../../config/saveCheck.js'
import { listCameras } from '../../config/summary.js'
import { forget, keep, KEEP_DELAY_MS, sessionStore, takeOffer } from './draftStorage.js'

export type LoadState = 'loading' | 'ready' | 'failed'

/** How long the page waits after a change before it hands the draft to the Homebridge UI. */
export const PUSH_DELAY_MS = 300

/**
 * Text in a field that cannot go into the config as it is, such as a port that is not a number.
 * The draft keeps the last value that could; the field keeps what the user typed.
 */
export interface PendingField {
  text: string
  /** What is wrong, in the words the field shows. */
  problem: string
  /** The field's label, for the list of problems. */
  label: string
  /** For the host of a stream address: the rest of the address, which has no host yet. */
  address?: UrlSource
}

/** Something to put right before saving: a camera's setting, or text in one of its fields. */
export type Problem
  = | SaveProblem
    | { index: number, name: string, code: 'field', field: string, label: string, problem: string }

export interface Store {
  loadState: ReadonlySignal<LoadState>
  draft: ReadonlySignal<ConfigDraft>
  cameras: ReadonlySignal<Array<CameraRow>>
  /** Fields whose text is not in the draft, by `pendingKey()`. */
  pending: ReadonlySignal<ReadonlyMap<string, PendingField>>
  /** What keeps the user from saving, in the order of the list. */
  problems: ReadonlySignal<Array<Problem>>
  /** Whether the draft differs from the config as loaded. */
  changed: ReadonlySignal<boolean>
  /** When the draft kept from an earlier visit was kept, while the page offers it. */
  offer: ReadonlySignal<number | undefined>
  /** Takes the kept draft as the draft, or drops it. */
  answerOffer: (restore: boolean) => void
  /** Applies a change to the draft. */
  edit: (change: (draft: ConfigDraft) => ConfigDraft) => void
  /** Notes text a field holds that cannot go into the config, or clears it with undefined. */
  setPending: (index: number, field: string, entry: PendingField | undefined) => void
  /**
   * Applies a change that adds, removes, moves or reverts cameras. `removed` is the place of a
   * camera that goes, `added` that of one that comes back, so that text pending in the others stays
   * with them; `cleared` is a camera whose pending text goes.
   */
  editCameras: (change: (draft: ConfigDraft) => ConfigDraft, moved?: { removed?: number, added?: number, cleared?: number }) => void
  /** Puts the draft back to the config as loaded. */
  discardAll: () => void
  /** Hands the draft to the Homebridge UI now rather than after the delay. */
  flush: () => void
  classicFormOpen: ReadonlySignal<boolean>
  showClassicForm: (show: boolean) => void
  /** Stops following the Homebridge UI. */
  stop: () => void
}

/** The place text held back in a field of Plugin Settings is kept under, as if it were a camera's. */
export const PLUGIN_SETTINGS = -1

export function pendingKey(index: number, field: string): string {
  return `${index}/${field}`
}

/** The config as `config.json` would have it: what JSON leaves out of an update is not saved. */
function asSaved(blocks: unknown): string {
  return JSON.stringify(blocks) ?? ''
}

function topKeys(blocks: unknown): Array<string> {
  const block = Array.isArray(blocks) ? blocks[0] : undefined
  return typeof block === 'object' && block !== null ? Object.keys(block) : []
}

export function createStore(host: Host, storage: Storage | undefined = sessionStore()): Store {
  const loadState = signal<LoadState>('loading')
  const offer = signal<Offer | undefined>(undefined)
  const draft = signal(loadConfig([]))
  const pending = signal<ReadonlyMap<string, PendingField>>(new Map())
  const bridgedNames = signal<Array<string>>([])
  const classicFormOpen = signal(false)

  // What the Homebridge UI holds now, and the top-level keys it may hold from an earlier update.
  let held = asSaved([])
  const heldKeys = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let keepTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const keepNow = (): void => {
    clearTimeout(keepTimer)
    keepTimer = undefined
    keep(storage, draft.value)
  }

  const problems = computed<Array<Problem>>(() => {
    const cameras = cameraList(draft.value)
    const fields: Array<Problem> = [...pending.value].map(([key, entry]) => {
      const [index, field] = [Number(key.slice(0, key.indexOf('/'))), key.slice(key.indexOf('/') + 1)]
      const name = cameras[index]?.name
      return { index, name: typeof name === 'string' ? name : '', code: 'field' as const, field, label: entry.label, problem: entry.problem }
    })
    return [...saveProblems(draft.value), ...fields].sort((a, b) => a.index - b.index)
  })

  const settled = (blocks: unknown): void => {
    held = asSaved(blocks)
    topKeys(blocks).forEach(key => heldKeys.add(key))
  }

  const push = (): void => {
    clearTimeout(timer)
    timer = undefined
    if (stopped || problems.value.length > 0) {
      return
    }
    const blocks = exportConfig(draft.value, heldKeys)
    if (asSaved(blocks) === held) {
      host.enableSave(true)
      return
    }
    const sent = asSaved(blocks)
    host.pushConfig(blocks).then(() => {
      settled(blocks)
      // A change made while this one was on its way goes next, and SAVE waits for it.
      if (!stopped && timer === undefined && sent === asSaved(exportConfig(draft.value, heldKeys)) && problems.value.length === 0) {
        host.enableSave(true)
      }
    }, () => {
      // The Homebridge UI keeps what it had. SAVE stays off until a change goes through.
    })
  }

  // After each change: SAVE goes off at once, and comes back once the Homebridge UI has the draft.
  // A draft with problems is not handed over at all.
  const changedNow = (): void => {
    if (stopped || draft.value.shape === 'unreadable') {
      return
    }
    clearTimeout(keepTimer)
    keepTimer = setTimeout(keepNow, KEEP_DELAY_MS)
    const valid = problems.value.length === 0
    const differs = asSaved(exportConfig(draft.value, heldKeys)) !== held
    if (!valid || differs) {
      host.enableSave(false)
    }
    clearTimeout(timer)
    timer = undefined
    if (valid && differs) {
      timer = setTimeout(push, PUSH_DELAY_MS)
    } else if (valid) {
      host.enableSave(true)
    }
  }

  const replace = (next: ConfigDraft): boolean => {
    if (next === draft.value) {
      return false
    }
    draft.value = next
    return true
  }

  host.loadConfig().then((blocks) => {
    // A change made in the classic form may have arrived first; it is the newer one.
    if (loadState.value === 'loading') {
      draft.value = loadConfig(blocks)
      settled(blocks)
      offer.value = takeOffer(storage, blocks)
      loadState.value = 'ready'
    }
  }, () => {
    if (loadState.value === 'loading') {
      loadState.value = 'failed'
    }
  })
  host.cachedAccessoryNames().then((names) => {
    bridgedNames.value = names
  }, () => {})
  const stopFollowing = host.onConfigChanged((blocks) => {
    // The classic form changed the config the Homebridge UI holds: it is the draft now, an edit of
    // the config as loaded, and the Homebridge UI already has it.
    batch(() => {
      if (loadState.value === 'loading') {
        draft.value = loadConfig(blocks)
        loadState.value = 'ready'
      } else {
        draft.value = adoptBlocks(draft.value, blocks)
      }
      pending.value = new Map()
      offer.value = undefined
    })
    settled(blocks)
    changedNow()
  })

  // SAVE is outside the page: the page loses the focus as soon as the user goes for it.
  const leave = (): void => {
    if (timer !== undefined) {
      push()
    }
    if (keepTimer !== undefined) {
      keepNow()
    }
  }
  globalThis.addEventListener?.('blur', leave)
  globalThis.addEventListener?.('pagehide', leave)

  return {
    loadState,
    draft,
    cameras: computed(() => {
      const rows = listCameras(draft.value, bridgedNames.value)
      const attention = new Set(problems.value.map(problem => problem.index))
      return rows.map(row => attention.has(row.index) ? { ...row, attention: true } : row)
    }),
    pending,
    problems,
    changed: computed(() => isChanged(draft.value)),
    offer: computed(() => offer.value?.savedAt),
    answerOffer: (restore) => {
      const offered = offer.value
      offer.value = undefined
      if (restore && offered) {
        draft.value = offered.draft
        changedNow()
      } else {
        forget(storage)
      }
    },
    edit: (change) => {
      if (replace(change(draft.value))) {
        changedNow()
      }
    },
    setPending: (index, field, entry) => {
      const key = pendingKey(index, field)
      const current = pending.value.get(key)
      if (current === entry || (current && entry && current.text === entry.text && current.problem === entry.problem && current.address === entry.address)) {
        return
      }
      const next = new Map(pending.value)
      if (entry) {
        next.set(key, entry)
      } else {
        next.delete(key)
      }
      pending.value = next
      changedNow()
    },
    editCameras: (change, moved = {}) => {
      const next = change(draft.value)
      if (next === draft.value) {
        return
      }
      batch(() => {
        const shifted = new Map<string, PendingField>()
        for (const [key, entry] of pending.value) {
          let index = Number(key.slice(0, key.indexOf('/')))
          const field = key.slice(key.indexOf('/') + 1)
          if (index === moved.cleared) {
            continue
          }
          if (moved.removed !== undefined) {
            if (index === moved.removed) {
              continue
            }
            index -= index > moved.removed ? 1 : 0
          }
          if (moved.added !== undefined && index >= moved.added) {
            index += 1
          }
          shifted.set(pendingKey(index, field), entry)
        }
        pending.value = shifted
        draft.value = next
      })
      changedNow()
    },
    discardAll: () => {
      batch(() => {
        draft.value = loadConfig(draft.value.original)
        pending.value = new Map()
      })
      changedNow()
    },
    flush: leave,
    classicFormOpen,
    showClassicForm: (show) => {
      host.showClassicForm(show)
      classicFormOpen.value = show
    },
    stop: () => {
      stopped = true
      clearTimeout(timer)
      clearTimeout(keepTimer)
      stopFollowing()
      globalThis.removeEventListener?.('blur', leave)
      globalThis.removeEventListener?.('pagehide', leave)
    },
  }
}
