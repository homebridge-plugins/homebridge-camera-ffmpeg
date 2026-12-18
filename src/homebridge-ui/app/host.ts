/**
 * The page's side of the Homebridge UI: the config, the cached accessories, the form made from the
 * schema, and requests to the page's own server.
 *
 * The plugin sets no minimum version of the Homebridge UI, so every call the page can do without
 * is looked for first and its absence, or its failure, is an empty answer.
 */
import type { IHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.interface'

export interface Host {
  /** The plugin's config blocks, as `config.json` has them. */
  loadConfig: () => Promise<unknown>
  /** The names of the accessories Homebridge has cached for this plugin. */
  cachedAccessoryNames: () => Promise<Array<string>>
  /**
   * Hands the Homebridge UI the plugin's config blocks. It keeps them for its SAVE button; nothing
   * is written to `config.json` before the user selects SAVE.
   */
  pushConfig: (blocks: unknown) => Promise<void>
  /** Lets the user select the Homebridge UI's SAVE button, or not. */
  enableSave: (enabled: boolean) => void
  /** Shows or hides the form the Homebridge UI makes from the schema, under the page. */
  showClassicForm: (show: boolean) => void
  /** Calls back with the config when the user changes it in that form. */
  onConfigChanged: (listener: (blocks: unknown) => void) => () => void
  /** Calls back once the Homebridge UI has handed over its style sheets. */
  onReady: (listener: () => void) => () => void
  /** Asks the page's server; rejects when the server is not running. */
  request: <T>(path: string, body?: unknown) => Promise<T>
  /** Calls back with the data of each event the page's server sends by this name. */
  onEvent: (name: string, listener: (data: unknown) => void) => () => void
  /** Whether Homebridge runs in Docker, where a network search may not reach the cameras. */
  runningInDocker: () => boolean
  /**
   * The language the Homebridge UI shows, such as `zh-TW`; undefined when it cannot say, or does
   * not within a second.
   */
  language: () => Promise<string | undefined>
  /** The version of the plugin the Homebridge UI has installed; undefined when it does not say. */
  pluginVersion: () => string | undefined
}

/** How long the page waits for the Homebridge UI to name its language before it draws in English. */
export const LANGUAGE_WAIT_MS = 1000

/** The parts of `window.homebridge` the page uses; older Homebridge UIs lack some. */
export type HomebridgeUi = Partial<IHomebridgePluginUi> & Pick<IHomebridgePluginUi, 'addEventListener' | 'removeEventListener'>

function listen(homebridge: HomebridgeUi, event: string, listener: (event: Event) => void): () => void {
  homebridge.addEventListener(event, listener)
  return () => homebridge.removeEventListener(event, listener)
}

export function connectHost(homebridge: HomebridgeUi): Host {
  const request = async <T>(path: string, body?: unknown): Promise<T> => {
    if (!homebridge.request) {
      throw new Error('This Homebridge UI cannot reach the plugin\'s server.')
    }
    return await homebridge.request(path, body)
  }
  return {
    loadConfig: async () => await homebridge.getPluginConfig?.() ?? [],
    cachedAccessoryNames: async () => {
      try {
        // Homebridge UIs before 4.37 leave this to the plugin's server.
        const accessories: unknown = homebridge.getCachedAccessories
          ? await homebridge.getCachedAccessories()
          : await request('/cachedAccessories')
        const own = homebridge.plugin?.name
        return (Array.isArray(accessories) ? accessories : [])
          .filter(accessory => typeof accessory?.displayName === 'string' && (!own || !accessory.plugin || accessory.plugin === own))
          .map(accessory => accessory.displayName as string)
      } catch {
        return []
      }
    },
    pushConfig: async (blocks) => {
      if (!homebridge.updatePluginConfig) {
        throw new Error('This Homebridge UI cannot take a config from the page.')
      }
      await homebridge.updatePluginConfig(blocks as Parameters<IHomebridgePluginUi['updatePluginConfig']>[0])
    },
    enableSave: (enabled) => {
      if (enabled) {
        homebridge.enableSaveButton?.()
      } else {
        homebridge.disableSaveButton?.()
      }
    },
    showClassicForm: (show) => {
      if (show) {
        homebridge.showSchemaForm?.()
      } else {
        homebridge.hideSchemaForm?.()
      }
    },
    onConfigChanged: listener => listen(homebridge, 'configChanged', event => listener((event as MessageEvent).data)),
    onReady: listener => listen(homebridge, 'ready', () => listener()),
    request,
    onEvent: (name, listener) => listen(homebridge, name, event => listener((event as MessageEvent).data)),
    runningInDocker: () => homebridge.serverEnv?.env?.runningInDocker === true,
    language: async () => {
      if (!homebridge.i18nCurrentLang) {
        return undefined
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const late = new Promise<undefined>((resolve) => {
          timer = setTimeout(resolve, LANGUAGE_WAIT_MS, undefined)
        })
        const language: unknown = await Promise.race([homebridge.i18nCurrentLang(), late])
        return typeof language === 'string' ? language : undefined
      } catch {
        return undefined
      } finally {
        clearTimeout(timer)
      }
    },
    pluginVersion: () => {
      const version: unknown = homebridge.plugin?.installedVersion
      return typeof version === 'string' && version !== '' ? version : undefined
    },
  }
}
