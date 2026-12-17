import { render } from 'preact'

import { connectHost } from './host.js'
import { followHostTheme } from './theme.js'

import './app.css'

const root = document.getElementById('camera-ffmpeg-settings')
if (root) {
  const host = connectHost(window.homebridge)
  root.classList.add('cf-app')
  const theme = followHostTheme(root)
  // The style sheets that colour the theme arrive just before the Homebridge UI says it is ready.
  host.onReady(theme.refresh)
  render(<div />, root)
  // Until the page has its own editor, the settings are the form the Homebridge UI makes from the schema.
  host.showClassicForm(true)
}
