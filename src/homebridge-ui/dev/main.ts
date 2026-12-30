/**
 * The settings page outside Homebridge, for work on it: `npm run ui:dev`. A mock stands in for the
 * Homebridge UI, with its real style sheet and theme classes. Not part of the package.
 *
 *   ?theme=orange   any Homebridge UI theme (default deep-purple)
 *   ?dark           dark mode
 *   ?lang=zh-TW     the language the Homebridge UI reports (default en)
 *   ?config=empty   no cameras; also `odd` (cameras the plugin cannot use) and `broken`
 */
import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'

import { CAMERA_STATUS_PATH } from '../protocol.js'

const CONFIGS: Record<string, unknown> = {
  cameras: [{
    name: 'Camera FFmpeg',
    cameras: [
      { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:secret@192.168.1.21:554/stream1' } },
      { name: 'Driveway', videoConfig: { source: '-i rtsp://192.168.1.22/live' } },
      { name: 'Garage', videoConfig: { source: '-f lavfi -i testsrc=size=1280x720 -f lavfi -i sine' } },
      { name: 'Backyard', videoConfig: { source: '-i rtsp://192.168.1.24/h264' } },
    ],
    platform: 'Camera-ffmpeg',
  }],
  empty: [],
  odd: [{
    platform: 'Camera-ffmpeg',
    cameras: [
      { name: 'A camera with a name long enough that it does not fit on a phone', videoConfig: { source: '-i rtsp://a-host-name-that-is-long.example.internal:8554/x' } },
      { name: 'Porch', videoConfig: { source: '-i http://192.168.1.30/video.mjpg' } },
      { name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.31/a' } },
      { name: 'Webcam', videoConfig: { source: '-f v4l2 -i /dev/video0' } },
      { name: 'Attic', videoConfig: {} },
      { videoConfig: { source: '-i rtsp://192.168.1.33/a' } },
    ],
  }],
  broken: 'not a config',
}

const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'deep-purple'
const dark = params.has('dark')

const homebridge = new MockHomebridgePluginUi()
const lang = params.get('lang') ?? 'en'
homebridge.i18nCurrentLang = async () => lang
homebridge.mockPluginConfig = CONFIGS[params.get('config') ?? 'cameras'] as never
const request = homebridge.request.bind(homebridge)
const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
homebridge.request = async (path: string, body?: unknown) => path !== CAMERA_STATUS_PATH
  ? request(path, body)
  : {
      status: {
        startedAt: hoursAgo(30),
        cameras: {
          'Front Door': { snapshot: { from: 'address', since: hoursAgo(30) }, motion: hoursAgo(1), recordings: { recorded: 12, empty: 1, last: hoursAgo(1), lastEmpty: hoursAgo(20) } },
          'Driveway': { snapshot: { from: 'video', since: hoursAgo(30), failing: hoursAgo(2) }, broken: { runs: 7, last: hoursAgo(3) } },
        },
      },
    } as never
homebridge.getCachedAccessories = async () => [{ displayName: 'Garage' }] as never
// The Homebridge UI shows its form under the page.
const form = document.createElement('div')
form.className = 'card card-body mt-3'
form.textContent = 'The Homebridge UI shows the form it makes from config.schema.json here.'
form.hidden = true
document.body.append(form)
homebridge.showSchemaForm = () => (form.hidden = false)
homebridge.hideSchemaForm = () => (form.hidden = true)
window.homebridge = homebridge

// The Homebridge UI's own style sheet; its file name changes with every version.
const sheets = import.meta.glob('/node_modules/homebridge-config-ui-x/public/styles-*.css', { query: '?url', import: 'default', eager: true })
for (const href of Object.values(sheets)) {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = String(href)
  document.head.append(link)
}
const page = document.createElement('style')
page.textContent = 'body { height: unset !important; padding: 16px; }'
document.head.append(page)

// The classes arrive after the page has loaded, as they do from the Homebridge UI.
document.body.classList.add(dark ? `config-ui-x-dark-mode-${theme}` : `config-ui-x-${theme}`, 'modal-content')
if (dark) {
  document.body.classList.add('dark-mode')
}

void import('../app/main.js')
