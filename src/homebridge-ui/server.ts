import { HomebridgePluginUiServer } from '@homebridge/plugin-ui-utils'

import { getVersion, PLUGIN_NAME } from '../settings.js'
import { cachedAccessories } from './server/cachedAccessories.js'
import { runtimeAnswer } from './server/runtime.js'

/**
 * The settings page's server. The Homebridge UI starts it when the user opens the page and stops
 * it when they close it. What it does is in ./server, as functions that can be tested without it.
 */
class PluginUiServer extends HomebridgePluginUiServer {
  constructor() {
    super()
    this.onRequest('/runtime', () => runtimeAnswer(this.homebridgeStoragePath, getVersion()))
    this.onRequest('/cachedAccessories', () => cachedAccessories(this.homebridgeStoragePath, PLUGIN_NAME))
    this.ready()
  }
}

function startPluginUiServer(): PluginUiServer {
  return new PluginUiServer()
}

startPluginUiServer()
