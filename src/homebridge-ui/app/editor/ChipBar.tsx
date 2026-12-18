import type { JSX } from 'preact'

import type { Store } from '../store.js'

import { Icon } from '../icons.js'
import { PLUGIN_SETTINGS } from '../store.js'
import { editorText, text } from '../strings.js'

/**
 * The camera list, folded into one line while a camera or the add screen is open: All Cameras
 * back to the list, a chip per camera with a dot for unsaved changes, Add, and Plugin Settings.
 */
export function ChipBar({ store, selected, onList, onOpen, onAdd }: {
  store: Store
  /** The open camera's place, 'add' or 'settings'. */
  selected: number | 'add' | 'settings'
  onList: () => void
  /** Opens a camera, or Plugin Settings for PLUGIN_SETTINGS. */
  onOpen: (index: number) => void
  onAdd: () => void
}): JSX.Element {
  return (
    <nav class="cf-chipbar" aria-label={editorText.cameras}>
      <div class="cf-chipbar-cameras">
        <button type="button" class="cf-nav-chip" onClick={onList}>
          <Icon name="grid" size={14} />
          {editorText.allCameras}
        </button>
        {store.cameras.value.map(camera => (
          <button
            type="button"
            key={camera.index}
            class="cf-nav-chip"
            aria-current={camera.index === selected ? 'page' : undefined}
            title={camera.name}
            onClick={() => onOpen(camera.index)}
          >
            <span class="cf-nav-chip-name">{camera.name}</span>
            {(camera.state || camera.attention) && (
              <span
                class={`cf-dot${camera.attention ? ' cf-dot-attention' : ''}`}
                role="img"
                aria-label={camera.attention ? text.needsAttention : camera.state === 'new' ? text.added : text.edited}
              />
            )}
          </button>
        ))}
      </div>
      <button type="button" class="cf-nav-chip" aria-current={selected === 'add' ? 'page' : undefined} onClick={onAdd}>
        <Icon name="plus" size={14} />
        {editorText.add}
      </button>
      <button
        type="button"
        class="cf-nav-chip cf-nav-chip-icon"
        aria-current={selected === 'settings' ? 'page' : undefined}
        aria-label={text.pluginSettings}
        title={text.pluginSettings}
        onClick={() => onOpen(PLUGIN_SETTINGS)}
      >
        <Icon name="gear" size={16} />
      </button>
    </nav>
  )
}
