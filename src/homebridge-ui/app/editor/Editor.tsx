import type { JSX, RefObject } from 'preact'

import type { PreviewMode } from '../../protocol.js'
import type { LastDelete } from '../deletion.js'
import type { Host } from '../host.js'
import type { PlayerOptions } from '../player/client.js'
import type { PreviewedStream } from '../PreviewPanel.js'
import type { Store } from '../store.js'
import type { TabId } from '../strings.js'
import type { Place } from './rows.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { cameraList, originalAt, revertCamera } from '../../../config/patch.js'
import { CameraState } from '../CameraList.js'
import { DeleteButton } from '../deletion.js'
import { rememberBitrate, rememberReport } from '../facts.js'
import { Icon } from '../icons.js'
import { PreviewPanel } from '../PreviewPanel.js'
import { useQuestionFocus } from '../questionFocus.js'
import { PLUGIN_SETTINGS } from '../store.js'
import { editorText } from '../strings.js'
import { useTitleFocus } from '../titleFocus.js'
import { UnsavedBanner } from '../UnsavedBanner.js'
import { AdvancedTab } from './AdvancedTab.js'
import { CameraTab } from './CameraTab.js'
import { ChipBar } from './ChipBar.js'
import { ConfigChanges } from './ConfigChanges.js'
import { ModernBadge, takesModernForm } from './ModernCamera.js'
import { MotionTab } from './MotionTab.js'
import { RecordingTab } from './RecordingTab.js'
import { SettingsCheck } from './SettingsCheck.js'
import { SnapshotsTab } from './SnapshotsTab.js'
import { SoundTab } from './SoundTab.js'
import { tabOf, Tabs } from './Tabs.js'
import { sendsHevc, VideoTab } from './VideoTab.js'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function RevertButton({ store, index, name, title }: { store: Store, index: number, name: string, title: RefObject<HTMLElement | null> }): JSX.Element {
  const [asking, setAsking] = useState(false)
  // REVERT is disabled once the camera is back as loaded, so focus goes to the camera's name then.
  const { opener, safe } = useQuestionFocus(asking, title)
  const changed = store.cameras.value[index]?.state === 'edited'
  return (
    <>
      <button type="button" class="btn btn-control cf-button" ref={opener} disabled={!changed || asking} onClick={() => setAsking(true)}>
        <Icon name="revert" />
        {editorText.revert}
      </button>
      {asking && changed && (
        <div class="alert alert-warning cf-alert cf-confirm cf-titlebar-confirm" role="group" aria-label={editorText.confirmRevert(name)}>
          <div class="cf-confirm-text cf-confirm-title">{editorText.confirmRevert(name)}</div>
          <div class="cf-confirm-buttons">
            <button type="button" class="btn btn-control cf-button" ref={safe} onClick={() => setAsking(false)}>{editorText.cancel}</button>
            <button
              type="button"
              class="btn btn-primary cf-button"
              onClick={() => {
                setAsking(false)
                store.editCameras(draft => revertCamera(draft, index), { cleared: index })
              }}
            >
              {editorText.revert}
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * One camera: the cameras folded into a line of chips, its name and state with REVERT, its
 * preview, its settings in seven tabs, and its JSON with what changed.
 */
export function Editor({ store, host, index, tab, onTab, onList, onOpen, onAdd, onDeleted, playerOptions }: {
  store: Store
  host: Host
  index: number
  tab: TabId
  onTab: (tab: TabId) => void
  onList: () => void
  onOpen: (index: number, tab?: TabId) => void
  onAdd: () => void
  /** After DELETE CAMERA: the page goes back to the list, which offers UNDO. */
  onDeleted?: (deleted: LastDelete) => void
  playerOptions?: PlayerOptions
}): JSX.Element | null {
  const row = store.cameras.value[index]
  const camera = cameraList(store.draft.value)[index]
  const [soundCheck, setSoundCheck] = useState<{ count: number, mode: PreviewMode }>()
  const [streamCheck, setStreamCheck] = useState<{ count: number, stream: PreviewedStream }>()
  const title = useRef<HTMLHeadingElement>(null)
  const gone = !row || !camera
  const videoConfig = camera && isObject(camera.videoConfig) ? camera.videoConfig : undefined

  // The camera was removed, here or in the classic form.
  useEffect(() => {
    if (gone) {
      onList()
    }
  }, [gone])
  useTitleFocus(title)
  if (gone) {
    return null
  }

  // The button goes with its tab, so the focus moves to the tab that opens.
  const go = (place: Place): void => {
    if (place === 'settings') {
      onOpen(PLUGIN_SETTINGS)
      return
    }
    onTab(place)
    document.getElementById(`cf-tab-${place}`)?.focus()
  }
  const withErrors = new Set(store.problems.value.filter(problem => problem.index === index).map(tabOf))
  // A camera in HomeKit's newer form passes its H.265 through in tiers, not through the live view.
  const modern = takesModernForm(camera)
  const hevc = sendsHevc(camera) && !modern
  if (hevc) {
    withErrors.add('video')
  }
  return (
    <div class="cf-page">
      <ChipBar store={store} selected={index} onList={onList} onOpen={onOpen} onAdd={onAdd} />
      <UnsavedBanner store={store} onOpen={onOpen} />
      <div class="cf-titlebar">
        <h5 class="cf-title cf-editor-title" ref={title} tabIndex={-1}>{row.name}</h5>
        <CameraState camera={row} />
        <ModernBadge host={host} camera={camera} />
        <div class="cf-titlebar-actions">
          <RevertButton key={index} store={store} index={index} name={row.name} title={title} />
          {onDeleted && <DeleteButton key={`d${index}`} store={store} index={index} name={row.name} onDeleted={onDeleted} />}
        </div>
      </div>
      {hevc && (
        <div class="alert alert-danger cf-alert" role="alert">
          <Icon name="error" />
          <span>{editorText.hevc}</span>
        </div>
      )}
      <SettingsCheck key={`c${index}`} store={store} index={index} notes={row.notes} onGo={go} title={title} />
      <PreviewPanel
        key={index}
        host={host}
        camera={{ name: row.name, videoConfig, onvif: camera.onvif }}
        playerOptions={playerOptions}
        chooseStream
        passedThrough={modern}
        onReport={(report, address) => rememberReport(address, report)}
        onBitrate={rememberBitrate}
        soundCheck={soundCheck}
        streamCheck={streamCheck}
      />
      <Tabs selected={tab} onSelect={onTab} withErrors={withErrors}>
        {tab === 'camera' && <CameraTab key={index} store={store} host={host} index={index} />}
        {tab === 'video' && <VideoTab key={index} store={store} host={host} index={index} />}
        {tab === 'recording' && <RecordingTab key={index} store={store} host={host} index={index} onGo={go} onCheckStream={stream => setStreamCheck({ count: (streamCheck?.count ?? 0) + 1, stream })} />}
        {tab === 'advanced' && <AdvancedTab key={index} store={store} index={index} />}
        {tab === 'snapshots' && <SnapshotsTab key={index} store={store} host={host} index={index} />}
        {tab === 'motion' && <MotionTab key={index} store={store} host={host} index={index} onGo={go} />}
        {tab === 'sound' && <SoundTab key={index} store={store} host={host} index={index} onTestSound={mode => setSoundCheck({ count: (soundCheck?.count ?? 0) + 1, mode })} />}
      </Tabs>
      <ConfigChanges before={originalAt(store.draft.value, ['cameras', index])} camera={camera} />
    </div>
  )
}
