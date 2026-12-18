/**
 * How the plugin connects to the MQTT broker, in one place, so that Test Connection on the settings
 * page connects exactly as the plugin will.
 */
import type { FfmpegPlatformConfig } from './settings.js'

export type MqttSettings = Pick<FfmpegPlatformConfig, 'mqtt' | 'portmqtt' | 'tlsmqtt' | 'usermqtt' | 'passmqtt'>

/** The broker's address with the port the plugin uses, as host:port; nothing secret. */
export function mqttHost(config: MqttSettings): string {
  return `${config.mqtt}:${config.portmqtt || '1883'}`
}

/** The URL and the sign-in the plugin hands the MQTT library. */
export function mqttConnection(config: MqttSettings): { url: string, options: { username?: string, password?: string } } {
  return {
    url: `${config.tlsmqtt ? 'mqtts://' : 'mqtt://'}${mqttHost(config)}`,
    options: { username: config.usermqtt, password: config.passmqtt },
  }
}
