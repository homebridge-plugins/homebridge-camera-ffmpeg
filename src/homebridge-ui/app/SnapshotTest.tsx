/**
 * Test Snapshot: takes the camera's snapshot on the page's server, the way the plugin takes it for
 * HomeKit, and shows it with how long it took, its size and how it came.
 *
 * The picture is drawn on a canvas from its bytes: the page's content policy allows no data: or
 * blob: images.
 */
import type { JSX } from 'preact'

import type { SnapshotTestAnswer } from '../protocol.js'
import type { Host } from './host.js'
import type { PreviewCamera } from './PreviewPanel.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { SNAPSHOT_TEST_PATH } from '../protocol.js'
import { snapshotText } from './strings.js'

const WIDTH = 240
const HEIGHT = 135

type State
  = | { phase: 'idle' }
    | { phase: 'running' }
    | { phase: 'done', answer: SnapshotTestAnswer }
    | { phase: 'error', message: string }

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

/** The picture, whole, centred on the canvas. */
async function draw(canvas: HTMLCanvasElement, answer: Extract<SnapshotTestAnswer, { ok: true }>): Promise<void> {
  if (typeof createImageBitmap === 'undefined') {
    return
  }
  const bitmap = await createImageBitmap(new Blob([bytesOf(answer.image)], { type: answer.type }))
  const scale = Math.min(WIDTH / bitmap.width, HEIGHT / bitmap.height)
  const width = bitmap.width * scale
  const height = bitmap.height * scale
  const context = canvas.getContext('2d')
  context?.clearRect(0, 0, WIDTH, HEIGHT)
  context?.drawImage(bitmap, (WIDTH - width) / 2, (HEIGHT - height) / 2, width, height)
  bitmap.close()
}

export function resultLine(answer: SnapshotTestAnswer): string {
  const parts = [snapshotText.took(answer.ms)]
  if (answer.ok) {
    if (answer.width && answer.height) {
      parts.push(snapshotText.size(answer.width, answer.height))
    }
    parts.push(snapshotText.bytes(answer.bytes))
  }
  parts.push(snapshotText.how(answer.how, answer.host))
  if (answer.ok && answer.auth) {
    parts.push(snapshotText.signedIn(answer.auth))
  }
  return parts.join(' \u00B7 ')
}

export function SnapshotTest({ host, camera }: { host: Host, camera: PreviewCamera }): JSX.Element {
  const [state, setState] = useState<State>({ phase: 'idle' })
  const canvas = useRef<HTMLCanvasElement>(null)
  const run = useRef(0)

  // Another camera: the last one's result goes.
  useEffect(() => {
    run.current += 1
    setState({ phase: 'idle' })
  }, [camera.name])

  useEffect(() => {
    if (state.phase === 'done' && state.answer.ok && canvas.current) {
      void draw(canvas.current, state.answer).catch(() => {})
    }
  }, [state])

  async function test(): Promise<void> {
    const mine = ++run.current
    setState({ phase: 'running' })
    try {
      const answer = await host.request<SnapshotTestAnswer>(SNAPSHOT_TEST_PATH, { videoConfig: camera.videoConfig, ...(camera.onvif !== undefined && { onvif: camera.onvif }) })
      if (mine === run.current) {
        setState({ phase: 'done', answer })
      }
    } catch (error) {
      if (mine === run.current) {
        setState({ phase: 'error', message: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) })
      }
    }
  }

  const answer = state.phase === 'done' ? state.answer : undefined
  return (
    <div class="cf-snapshot">
      <button type="button" class="btn btn-control cf-button" disabled={state.phase === 'running' || !camera.videoConfig} onClick={() => void test()}>
        {state.phase === 'running' ? snapshotText.running : snapshotText.test}
      </button>
      <div role="status">
        {answer?.ok && (
          <>
            <canvas ref={canvas} class="cf-snapshot-picture" width={WIDTH} height={HEIGHT} role="img" aria-label={snapshotText.picture} />
            <p class="cf-snapshot-result">{resultLine(answer)}</p>
          </>
        )}
        {answer?.handedOver && <p class="cf-snapshot-result">{`${snapshotText.handedOver} ${answer.handedOver}`}</p>}
        {answer?.fellBack && <p class="cf-snapshot-result">{`${snapshotText.fellBack} ${answer.fellBack}`}</p>}
        {answer && !answer.ok && (
          <>
            <p class="cf-snapshot-result cf-snapshot-failed">{`${snapshotText.failed} ${answer.error}`}</p>
            <p class="cf-snapshot-result">{resultLine(answer)}</p>
            {answer.line && <pre class="cf-snapshot-line">{answer.line}</pre>}
          </>
        )}
        {state.phase === 'error' && <p class="cf-snapshot-result cf-snapshot-failed">{`${snapshotText.failed} ${state.message}`}</p>}
      </div>
    </div>
  )
}
