import type { JSX } from 'preact'

import type { Host } from './host.js'
import type { Store } from './store.js'
import type { TabId } from './strings.js'

import { useState } from 'preact/hooks'

import { CameraList } from './CameraList.js'
import { DraftOffer } from './DraftOffer.js'
import { Editor } from './editor/Editor.js'

/** The list of cameras, or one camera; first, changes kept from an earlier visit, if any. */
export function App({ store, host }: { store: Store, host: Host }): JSX.Element {
  const [open, setOpen] = useState<number>()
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
        onAdd={() => setOpen(undefined)}
      />
    )
  }
  return <CameraList store={store} onOpen={setOpen} />
}
