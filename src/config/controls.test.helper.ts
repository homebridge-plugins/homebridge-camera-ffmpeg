// The cameras the control tests run over: every camera shared in docs/_configs, a few the docs
// miss, and one added on this visit.
import type { ConfigDraft } from './patch.js'

import { docConfigs } from './docSamples.test.helper.js'
import { addCamera, cameraList, loadConfig } from './patch.js'

/** Cameras the page sees often and the shared ones miss, each in a block of its own. */
const HAND_MADE: Array<Record<string, unknown>> = [
  { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/Streaming/Channels/101' } },
  { name: 'Spaced', videoConfig: { source: '-re  -rtsp_transport   udp -i  rtsp://192.168.1.22/live', subSource: '-i rtsp://u:p@192.168.1.22/sub' } },
  { name: 'Late transport', videoConfig: { source: '-re -rtsp_transport tcp -i RTSP://192.168.1.23/a' } },
  { name: 'Plain', videoConfig: { source: '-i http://192.168.1.24/video.mjpg' } },
  { name: 'Odd values', manufacturer: 7, model: null, videoConfig: { source: '-i x' } },
  { name: 'No video settings' },
]

export function controlCameras(): Array<{ label: string, draft: ConfigDraft, index: number }> {
  const found: Array<{ label: string, draft: ConfigDraft, index: number }> = []
  for (const { file, block } of docConfigs().blocks) {
    const draft = loadConfig([block])
    cameraList(draft).forEach((_, index) => found.push({ label: `${file} #${index}`, draft, index }))
  }
  HAND_MADE.forEach(camera => found.push({ label: String(camera.name), draft: loadConfig([{ platform: 'Camera-ffmpeg', cameras: [camera] }]), index: 0 }))
  // A camera added on this visit has nothing to go back to but itself.
  const added = addCamera(loadConfig([]), { name: 'New', videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.30/live' } })
  found.push({ label: 'new camera', draft: added, index: 0 })
  return found
}
