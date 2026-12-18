import { render } from 'preact'

import { App } from './App.js'
import { connectHost } from './host.js'
import { createStore } from './store.js'
import { pageLanguage, setLanguage } from './strings.js'
import { followHostTheme } from './theme.js'
import './app.css'

async function start(root: HTMLElement): Promise<void> {
  const host = connectHost(window.homebridge)
  root.classList.add('cf-app')
  const theme = followHostTheme(root)
  // The style sheets that colour the theme arrive just before the Homebridge UI says it is ready.
  host.onReady(theme.refresh)
  const store = createStore(host)
  // The texts are read as the page draws, so the language is settled first.
  root.lang = await setLanguage(pageLanguage(await host.language()))
  render(<App store={store} host={host} />, root)
}

const root = document.getElementById('camera-ffmpeg-settings')
if (root) {
  void start(root)
}
