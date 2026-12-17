/**
 * What the page knows: the config as the Homebridge UI holds it, and the accessories Homebridge has
 * cached for the plugin. The page only reads here. It never sends a config back, so opening the
 * page and closing it again changes nothing in `config.json`.
 */
import type { ReadonlySignal } from '@preact/signals'

import type { ConfigDraft } from '../../config/patch.js'
import type { CameraRow } from '../../config/summary.js'
import type { Host } from './host.js'

import { computed, signal } from '@preact/signals'

import { loadConfig } from '../../config/patch.js'
import { listCameras } from '../../config/summary.js'

export type LoadState = 'loading' | 'ready' | 'failed'

export interface Store {
  loadState: ReadonlySignal<LoadState>
  draft: ReadonlySignal<ConfigDraft>
  cameras: ReadonlySignal<Array<CameraRow>>
  classicFormOpen: ReadonlySignal<boolean>
  showClassicForm: (show: boolean) => void
  /** Stops following the Homebridge UI. */
  stop: () => void
}

export function createStore(host: Host): Store {
  const loadState = signal<LoadState>('loading')
  const draft = signal(loadConfig([]))
  const bridgedNames = signal<Array<string>>([])
  const classicFormOpen = signal(false)

  host.loadConfig().then((blocks) => {
    // A change made in the classic form may have arrived first; it is the newer one.
    if (loadState.value === 'loading') {
      draft.value = loadConfig(blocks)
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
  const stop = host.onConfigChanged((blocks) => {
    draft.value = loadConfig(blocks)
    loadState.value = 'ready'
  })

  return {
    loadState,
    draft,
    cameras: computed(() => listCameras(draft.value, bridgedNames.value)),
    classicFormOpen,
    showClassicForm: (show) => {
      host.showClassicForm(show)
      classicFormOpen.value = show
    },
    stop,
  }
}
