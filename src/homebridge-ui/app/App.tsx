import type { JSX } from 'preact'

import type { Host } from './host.js'
import type { Store } from './store.js'

import { useState } from 'preact/hooks'

import { CameraList } from './CameraList.js'
import { DraftOffer } from './DraftOffer.js'
import { Editor } from './Editor.js'

/** The list of cameras, or one camera; first, changes kept from an earlier visit, if any. */
export function App({ store, host }: { store: Store, host: Host }): JSX.Element {
  const [open, setOpen] = useState<number>()
  const offered = store.offer.value
  if (offered !== undefined) {
    return <DraftOffer store={store} savedAt={offered} />
  }
  if (open !== undefined) {
    return <Editor store={store} host={host} index={open} onBack={() => setOpen(undefined)} />
  }
  return <CameraList store={store} onOpen={setOpen} />
}
