import type { JSX } from 'preact'

import type { CameraRow } from '../../config/summary.js'
import type { LastDelete } from './deletion.js'
import type { Store } from './store.js'
import type { TabId } from './strings.js'

import { useState } from 'preact/hooks'

import { DeletedLines } from './deletion.js'
import { Icon } from './icons.js'
import { Logo } from './logo.js'
import { PLUGIN_SETTINGS } from './store.js'
import { addressText, blockedText, checkText, text } from './strings.js'
import { UnsavedBanner } from './UnsavedBanner.js'

const INFO_DISMISSED = 'camera-ffmpeg.listInfoDismissed'

// The browser may refuse the page its storage; the line then comes back with each visit.
function infoDismissed(): boolean {
  try {
    return localStorage.getItem(INFO_DISMISSED) === '1'
  } catch {
    return false
  }
}

function dismissInfo(): void {
  try {
    localStorage.setItem(INFO_DISMISSED, '1')
  } catch {}
}

/**
 * The one thing about a camera that most needs saying: that a change to it has to be put right
 * before saving, that the plugin cannot use it, that it has unsaved changes, and last that an
 * older version left it on the bridge. That last one is no fault, so it reads as a plain fact.
 */
export function CameraState({ camera }: { camera: CameraRow }): JSX.Element | null {
  if (camera.attention) {
    return (
      <span class="cf-state cf-state-attention" title={text.needsAttentionHint}>
        <Icon name="warning" size={13} />
        {text.needsAttention}
      </span>
    )
  }
  if (camera.blockedBy) {
    return (
      <span class="cf-state cf-state-attention" title={text.notInHomeKit}>
        <Icon name="warning" size={13} />
        {blockedText(camera.blockedBy)}
      </span>
    )
  }
  if (camera.state) {
    return (
      <span class="cf-state cf-state-changed">
        <span class="cf-dot" aria-hidden="true" />
        {camera.state === 'new' ? text.added : text.edited}
      </span>
    )
  }
  if (camera.bridged) {
    return <span class="cf-state cf-state-quiet" title={text.bridgedHint}>{text.bridged}</span>
  }
  return null
}

/** That a camera's settings need a look. Quiet, and not beside a state that matters more. */
function NotesMark({ camera }: { camera: CameraRow }): JSX.Element | null {
  if (camera.notes.length === 0 || camera.attention || camera.blockedBy || camera.state) {
    return null
  }
  return <span class="cf-state cf-state-quiet cf-state-notes" title={checkText.count(camera.notes.length)}>{text.toReview(camera.notes.length)}</span>
}

// With a camera on the bridge in the list, the line says why that one is not an accessory of its own.
function ListInfo({ bridged }: { bridged: boolean }): JSX.Element | null {
  const [dismissed, setDismissed] = useState(infoDismissed)
  if (dismissed) {
    return null
  }
  return (
    <div class="cf-info">
      <Icon name="info" />
      <div class="cf-info-text">{bridged ? text.listInfoBridged : text.listInfo}</div>
      <button
        type="button"
        class="cf-icon-button"
        aria-label={text.dismiss}
        onClick={() => {
          dismissInfo()
          setDismissed(true)
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  )
}

function AddButton({ onAdd, primary = false }: { onAdd: () => void, primary?: boolean }): JSX.Element {
  return (
    <button type="button" class={`btn ${primary ? 'btn-primary' : 'btn-control'} cf-button`} onClick={onAdd}>
      <Icon name="plus" />
      {text.addCamera}
    </button>
  )
}

function SettingsButton({ onOpen }: { onOpen: (index: number) => void }): JSX.Element {
  return (
    <button type="button" class="btn btn-control cf-button" onClick={() => onOpen(PLUGIN_SETTINGS)}>
      <Icon name="gear" />
      {text.pluginSettings}
    </button>
  )
}

function ClassicFormButton({ store, primary = false }: { store: Store, primary?: boolean }): JSX.Element {
  const open = store.classicFormOpen.value
  return (
    <button
      type="button"
      class={`btn ${primary ? 'btn-primary' : 'btn-control'} cf-button`}
      aria-expanded={open}
      onClick={() => store.showClassicForm(!open)}
    >
      {open ? text.closeClassicForm : text.openClassicForm}
    </button>
  )
}

/**
 * The camera list: one line per camera with its name, where its stream comes from and, at most, one
 * state. All of it is read from the config. Nothing here connects to a camera or changes the config;
 * a camera's line opens it.
 */
export function CameraList({ store, onOpen, onAdd, lastDelete }: {
  store: Store
  onOpen?: (index: number, tab?: TabId) => void
  onAdd?: () => void
  /** The camera deleted last on this visit, which UNDO brings back exactly. */
  lastDelete?: LastDelete
}): JSX.Element {
  const loadState = store.loadState.value
  const cameras = store.cameras.value
  const shape = store.draft.value.shape

  if (loadState === 'loading') {
    return <p class="cf-muted" role="status">{text.loading}</p>
  }
  if (loadState === 'failed' || shape === 'unreadable') {
    return (
      <div class="cf-page">
        <div class="alert alert-warning cf-alert" role="alert">{loadState === 'failed' ? text.notLoaded : text.notReadable}</div>
        <div class="cf-actions"><ClassicFormButton store={store} /></div>
      </div>
    )
  }
  if (cameras.length === 0) {
    return (
      <div class="cf-page">
        <div class="cf-head">
          <h5 class="cf-title">{text.cameras}</h5>
          {onOpen && <div class="cf-actions">{<SettingsButton onOpen={onOpen} />}</div>}
        </div>
        <DeletedLines store={store} last={lastDelete} />
        <div class="cf-empty">
          <Logo size={64} />
          <h5 class="cf-title">{text.noCameras}</h5>
          <div class="cf-empty-text">{text.noCamerasHint}</div>
          <div class="cf-actions">
            {onAdd && <AddButton onAdd={onAdd} primary />}
            {/* The classic form opens from Help on Plugin Settings. Without a block yet, it has nothing to show. */}
            {!onOpen && (shape !== 'empty' || !onAdd) && <ClassicFormButton store={store} primary={!onAdd} />}
          </div>
        </div>
        <UnsavedBanner store={store} onOpen={onOpen} />
      </div>
    )
  }
  return (
    <div class="cf-page">
      <div class="cf-head">
        <h5 class="cf-title">{text.cameras}</h5>
        <span class="cf-count">{cameras.length}</span>
        <div class="cf-actions">
          {!onOpen && <ClassicFormButton store={store} />}
          {onAdd && <AddButton onAdd={onAdd} />}
          {onOpen && <SettingsButton onOpen={onOpen} />}
        </div>
      </div>
      <ListInfo bridged={cameras.some(camera => camera.bridged)} />
      <DeletedLines store={store} last={lastDelete} />
      <ul class="list-group cf-cameras" aria-label={text.cameras}>
        {cameras.map((camera) => {
          const address = addressText(camera.address)
          // The titles show in full what a narrow column cuts short.
          return (
            <li class="list-group-item cf-camera" key={camera.index}>
              {onOpen
                ? <button type="button" class="cf-camera-name cf-camera-open" title={camera.name} onClick={() => onOpen(camera.index)}>{camera.name}</button>
                : <span class="cf-camera-name" title={camera.name}>{camera.name}</span>}
              <span class="cf-camera-state">
                <CameraState camera={camera} />
                <NotesMark camera={camera} />
              </span>
              <span class="cf-camera-address" title={address}>{address}</span>
            </li>
          )
        })}
      </ul>
      {store.classicFormOpen.value && (
        <p class="cf-muted cf-note" role="status">
          {text.classicFormOpen}
          {onOpen && (
            <>
              {' '}
              <button type="button" class="btn btn-link cf-link" onClick={() => store.showClassicForm(false)}>{text.closeClassicForm}</button>
            </>
          )}
        </p>
      )}
      <UnsavedBanner store={store} onOpen={onOpen} />
    </div>
  )
}
