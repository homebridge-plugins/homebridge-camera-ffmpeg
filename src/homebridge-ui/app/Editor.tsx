import type { JSX } from 'preact'

import type { Host } from './host.js'
import type { PlayerOptions } from './player/client.js'
import type { Store } from './store.js'

import { useEffect } from 'preact/hooks'

import { cameraList } from '../../config/patch.js'
import { CameraState } from './CameraList.js'
import { PreviewPanel } from './PreviewPanel.js'
import { editorText } from './strings.js'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * One camera: its name and state, and its preview. The settings themselves come in later; for now
 * the classic form changes them, and the preview follows.
 */
export function Editor({ store, host, index, onBack, playerOptions }: { store: Store, host: Host, index: number, onBack: () => void, playerOptions?: PlayerOptions }): JSX.Element | null {
  const row = store.cameras.value[index]
  const camera = cameraList(store.draft.value)[index]
  const gone = !row || !camera

  // The camera was removed in the classic form.
  useEffect(() => {
    if (gone) {
      onBack()
    }
  }, [gone])
  if (gone) {
    return null
  }

  return (
    <div class="cf-page">
      <div class="cf-head">
        <button type="button" class="btn btn-link cf-back" onClick={onBack}>
          <span aria-hidden="true">‹</span>
          {' '}
          {editorText.allCameras}
        </button>
      </div>
      <div class="cf-head">
        <h5 class="cf-title cf-editor-title">{row.name}</h5>
        <CameraState camera={row} />
      </div>
      <PreviewPanel host={host} camera={{ name: row.name, videoConfig: isObject(camera.videoConfig) ? camera.videoConfig : undefined }} playerOptions={playerOptions} />
    </div>
  )
}
