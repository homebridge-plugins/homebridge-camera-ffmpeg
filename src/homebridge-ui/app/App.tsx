import type { JSX } from 'preact'

import type { AddStep } from './add/AddCamera.js'
import type { Host } from './host.js'
import type { Store } from './store.js'
import type { TabId } from './strings.js'

import { useState } from 'preact/hooks'

import { AddCamera } from './add/AddCamera.js'
import { CameraList } from './CameraList.js'
import { DraftOffer } from './DraftOffer.js'
import { Editor } from './editor/Editor.js'

/** The list of cameras, one camera, or adding one; first, changes kept from an earlier visit, if any. */
export function App({ store, host }: { store: Store, host: Host }): JSX.Element {
  const [open, setOpenCamera] = useState<number>()
  const [adding, setAdding] = useState<AddStep>()
  const setOpen = (index: number | undefined): void => {
    setAdding(undefined)
    setOpenCamera(index)
  }
  const add = (): void => {
    setOpenCamera(undefined)
    setAdding('start')
  }
  // The tab stays as it is from one camera to the next.
  const [tab, setTab] = useState<TabId>('camera')
  const offered = store.offer.value
  if (offered !== undefined) {
    return <DraftOffer store={store} savedAt={offered} />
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
  return <CameraList store={store} onOpen={setOpen} onAdd={add} />
}
