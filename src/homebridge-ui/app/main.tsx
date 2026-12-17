import { render } from 'preact'

import './app.css'

const root = document.getElementById('camera-ffmpeg-settings')
if (root) {
  render(<div class="cf-app" />, root)
}
// Until the page has its own editor, the settings are the form the Homebridge UI makes from the schema.
window.homebridge?.showSchemaForm()
