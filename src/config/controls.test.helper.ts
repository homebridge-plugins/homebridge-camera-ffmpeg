// The cameras the control tests run over: every camera shared in docs/_configs, a few the docs
// miss, and one added on this visit; and the platform blocks the Plugin Settings controls run over.
import type { ConfigDraft } from './patch.js'

import { docConfigs } from './docSamples.test.helper.js'
import { oddConfigs } from './oddConfigs.test.helper.js'
import { addCamera, cameraList, loadConfig } from './patch.js'

/** Cameras the page sees often and the shared ones miss, each in a block of its own. */
const HAND_MADE: Array<Record<string, unknown>> = [
  { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/Streaming/Channels/101' } },
  { name: 'Spaced', videoConfig: { source: '-re  -rtsp_transport   udp -i  rtsp://192.168.1.22/live', subSource: '-i rtsp://u:p@192.168.1.22/sub' } },
  { name: 'Late transport', videoConfig: { source: '-re -rtsp_transport tcp -i RTSP://192.168.1.23/a' } },
  { name: 'Plain', videoConfig: { source: '-i http://192.168.1.24/video.mjpg' } },
  { name: 'Odd values', manufacturer: 7, model: null, videoConfig: { source: '-i x' } },
  { name: 'No video settings' },
  // The classic form writes `events: false` into every camera's onvif block, linked or not.
  { name: 'Saved by the classic form', motion: false, videoConfig: { source: '-i rtsp://192.168.1.42/live', debug: false }, onvif: { events: false } },
  // Set up from a camera model, then saved by the classic form.
  { name: 'Set up from a model', manufacturer: 'Reolink', model: 'RLC-410W', template: 'reolink/rlc-410w', motion: false, videoConfig: { source: '-rtsp_transport tcp -re -i rtsp://admin:hunter2@192.168.1.43:554/h264Preview_01_main', debug: false }, onvif: { events: false } },
  {
    name: 'Linked to ONVIF',
    videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.40:554/Streaming/Channels/101', subSource: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.40:554/Streaming/Channels/102' },
    onvif: { address: 'http://192.168.1.40/onvif/device_service', username: 'admin', password: 'hunter2', deviceId: 'urn:uuid:5f5a69c2-e0ae-504f-829b-00a1b2c3d4e5', profile: 'Profile_1', subProfile: 'Profile_2' },
  },
  {
    name: 'ONVIF events',
    motion: true,
    doorbell: true,
    videoConfig: { source: '-i rtsp://192.168.1.41/live' },
    onvif: {
      address: 'http://192.168.1.41:8000/onvif/device_service',
      username: 'onvif',
      password: 'p@ss word',
      profile: '000',
      events: true,
      motion: { topics: [{ topic: 'RuleEngine/CellMotionDetector/Motion', item: 'IsMotion' }], end: 'camera', hold: 20 },
      doorbell: { topics: [{ topic: 'Visitor', match: 'contains' }] },
    },
  },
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

/** Plugin settings the page sees often and the shared configs miss, each in a block of its own. */
const HAND_MADE_BLOCKS: Array<Record<string, unknown>> = [
  // The classic form writes every switch, also the ones that are off.
  { name: 'Camera FFmpeg', porthttp: 8080, localhttp: false, mqtt: '192.168.1.5', tlsmqtt: false, cameras: [{ name: 'A', videoConfig: { source: '-i x' }, onvif: { events: false } }], platform: 'Camera-ffmpeg' },
  { platform: 'Camera-ffmpeg', porthttp: '18947', localhttp: true, tokenhttp: 'secret-token', mqtt: '127.0.0.1', portmqtt: 18883, usermqtt: 'hb', passmqtt: 'mqtt-pass', videoProcessor: '/usr/local/bin/ffmpeg', cameras: [] },
  { cameras: [{ name: 'A', videoConfig: { source: '-i x' } }], porthttp: 0, mqtt: '', name: '' },
]

/** The platform blocks of every shared config, the odd ones the page can edit, and a fresh install. */
export function controlBlocks(): Array<{ label: string, draft: ConfigDraft }> {
  const found: Array<{ label: string, draft: ConfigDraft }> = []
  for (const { file, block } of docConfigs().blocks) {
    found.push({ label: file, draft: loadConfig([block]) })
  }
  for (const [label, config] of Object.entries(oddConfigs())) {
    const draft = loadConfig(config)
    if (draft.shape !== 'unreadable') {
      found.push({ label, draft })
    }
  }
  HAND_MADE_BLOCKS.forEach((block, index) => found.push({ label: `hand-made block ${index + 1}`, draft: loadConfig([block]) }))
  return found
}
