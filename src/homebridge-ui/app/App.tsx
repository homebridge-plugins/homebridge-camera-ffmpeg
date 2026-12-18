import type { JSX } from 'preact'

import type { AddStep } from './add/AddCamera.js'
import type { LastDelete } from './deletion.js'
import type { Host } from './host.js'
import type { Store } from './store.js'
import type { TabId } from './strings.js'

import { useState } from 'preact/hooks'

import { AddCamera } from './add/AddCamera.js'
import { CameraList } from './CameraList.js'
import { DraftOffer } from './DraftOffer.js'
import { Editor } from './editor/Editor.js'
import { PluginSettings } from './settings/PluginSettings.js'
import { PLUGIN_SETTINGS } from './store.js'

/**
 * The list of cameras, one camera, adding one, or Plugin Settings; first, changes kept from an
 * earlier visit, if any.
 */
export function App({ store, host }: { store: Store, host: Host }): JSX.Element {
  /** The open camera's place, or PLUGIN_SETTINGS. */
  const [open, setOpenCamera] = useState<number>()
  // The tab stays as it is from one camera to the next.
  const [tab, setTab] = useState<TabId>('camera')
  const [adding, setAdding] = useState<AddStep>()
  const [lastDelete, setLastDelete] = useState<LastDelete>()
  const setOpen = (index: number | undefined, tab?: TabId): void => {
    setAdding(undefined)
    setOpenCamera(index)
    if (tab && index !== PLUGIN_SETTINGS) {
      setTab(tab)
    }
  }
  const add = (): void => {
    setOpenCamera(undefined)
    setAdding('start')
  }
  const offered = store.offer.value
  if (offered !== undefined) {
    return <DraftOffer store={store} savedAt={offered} />
  }
  if (open === PLUGIN_SETTINGS) {
    return <PluginSettings store={store} host={host} onList={() => setOpen(undefined)} onOpen={setOpen} onAdd={add} />
  }
  if (open !== undefined) {
    return (
      <Editor
        store={store}
        host={host}
        index={open}
        tab={tab}
        onTab={setTab}
        onList={() => setOpen(undefined)}
        onOpen={setOpen}
        onAdd={add}
        onDeleted={(deleted) => {
          setLastDelete(deleted)
          setOpen(undefined)
        }}
      />
    )
  }
  if (adding !== undefined) {
    return (
      <AddCamera
        store={store}
        host={host}
        step={adding}
        onStep={setAdding}
        onCancel={() => setOpen(undefined)}
        onAdded={setOpen}
        onList={() => setOpen(undefined)}
        onOpen={setOpen}
      />
    )
  }
  return <CameraList store={store} onOpen={setOpen} onAdd={add} lastDelete={lastDelete} />
}
