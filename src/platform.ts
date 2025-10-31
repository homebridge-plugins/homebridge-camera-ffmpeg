import type { Buffer } from 'node:buffer'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

import type { API, CharacteristicSetCallback, CharacteristicValue, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge'

import type { AutomationReturn, CameraConfig, FfmpegPlatformConfig, MqttAction } from './settings.js'

import { createHash, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { env } from 'node:process'
import readline from 'node:readline'

import { APIEvent, CharacteristicEventTypes, PlatformAccessoryEvent } from 'homebridge'
import mqtt from 'mqtt'

import { Logger } from './logger.js'
import { getVersion, PLATFORM_NAME, PLUGIN_NAME } from './settings.js'
import { StreamingDelegate } from './streamingDelegate.js'

const version = getVersion()

// Automation requests need no body. Cameras may still POST their own event data; drop anything larger.
const MAX_HTTP_BODY_BYTES = 64 * 1024

/**
 * Splits an automation URL such as /motion?Camera%20Name&token=secret into its path, the camera
 * name and the token. The token must come last, so camera names that contain & keep working.
 */
export function parseAutomationUrl(url: string): { path: string, name: string, token?: string } | undefined {
  const spliturl = url.split('?')
  if (spliturl.length !== 2) {
    return undefined
  }
  let query = spliturl[1]
  let token: string | undefined
  const withToken = /^(.*)&token=([^&]*)$/.exec(query)
  if (withToken) {
    query = withToken[1]
    token = withToken[2]
  }
  try {
    return {
      path: spliturl[0],
      name: decodeURIComponent(query).split('=')[0],
      token: token === undefined ? undefined : decodeURIComponent(token),
    }
  } catch {
    // Bad percent-encoding throws a URIError.
    return undefined
  }
}

/**
 * Compares tokens in constant time, so the time an answer takes says nothing about the token.
 */
export function tokenMatches(expected: string, given: string | undefined): boolean {
  if (given === undefined) {
    return false
  }
  const hash = (value: string): Buffer => createHash('sha256').update(value).digest()
  return timingSafeEqual(hash(expected), hash(given))
}

/**
 * Whether a Host header names this computer. With localhttp on, other host names come from web
 * pages that point their own domain at 127.0.0.1 to reach local servers.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) {
    return false
  }
  const name = host.toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1')
  return name === 'localhost' || name === '::1' || /^127(?:\.\d{1,3}){3}$/.test(name)
}

interface MotionDetectionInfo {
  process: ChildProcessWithoutNullStreams
  restartTimeout?: NodeJS.Timeout
  lastMotionTime?: number
}

export class FfmpegPlatform implements DynamicPlatformPlugin {
  private readonly log: Logger
  private readonly api: API
  private readonly config: FfmpegPlatformConfig
  private readonly cameraConfigs: Map<string, CameraConfig> = new Map()
  private readonly cachedAccessories: Array<PlatformAccessory> = []
  private readonly accessories: Array<PlatformAccessory> = []
  private readonly motionTimers: Map<string, NodeJS.Timeout> = new Map()
  private readonly doorbellTimers: Map<string, NodeJS.Timeout> = new Map()
  private readonly mqttActions: Map<string, Map<string, Array<MqttAction>>> = new Map()
  private readonly motionDetectionProcesses: Map<string, MotionDetectionInfo> = new Map()

  constructor(log: Logging, config: PlatformConfig, api: API) {
    this.log = new Logger(log)
    this.api = api
    this.config = config as FfmpegPlatformConfig

    this.config.cameras?.forEach((cameraConfig: CameraConfig) => {
      let error = false

      if (!cameraConfig.name) {
        this.log.error('One of your cameras has no name configured. This camera will be skipped.')
        cameraConfig.name = `Camera ${this.cameraConfigs.size + 1}`
        error = false
      }
      if (!cameraConfig.videoConfig) {
        this.log.error('The videoConfig section is missing from the config. This camera will be skipped.', cameraConfig.name)
        error = true
      } else {
        if (!cameraConfig.videoConfig.source) {
          this.log.error('There is no source configured for this camera. This camera will be skipped.', cameraConfig.name)
          error = true
        } else {
          const sourceArgs = cameraConfig.videoConfig.source.split(/\s+/)
          if (!sourceArgs.includes('-i')) {
            this.log.warn('The source for this camera is missing "-i", it is likely misconfigured.', cameraConfig.name)
          }
        }
        if (cameraConfig.videoConfig.stillImageSource) {
          const stillSource = cameraConfig.videoConfig.stillImageSource.trim()
          // Check if it's a direct HTTP/HTTPS URL (doesn't need -i)
          const isDirectUrl = /^https?:\/\/\S+$/.test(stillSource)

          if (!isDirectUrl) {
            // Only validate FFmpeg-style sources
            const stillArgs = stillSource.split(/\s+/)
            if (!stillArgs.includes('-i')) {
              this.log.warn('The stillImageSource for this camera is missing "-i", it is likely misconfigured.', cameraConfig.name)
            }
          }
        }
        if (cameraConfig.videoConfig.vcodec === 'copy' && cameraConfig.videoConfig.videoFilter) {
          this.log.warn('A videoFilter is defined, but the copy vcodec is being used. This will be ignored.', cameraConfig.name)
        }
      }

      if (!error) {
        const uuid = this.api.hap.uuid.generate(cameraConfig.name ?? `Camera ${this.cameraConfigs.size + 1}`)
        if (this.cameraConfigs.has(uuid)) {
          // Camera names must be unique
          this.log.warn('Multiple cameras are configured with this name. Duplicate cameras will be skipped.', cameraConfig.name)
        } else {
          this.cameraConfigs.set(uuid, cameraConfig)
        }
      }
    })

    api.on(APIEvent.DID_FINISH_LAUNCHING, this.didFinishLaunching.bind(this))
  }

  addMqttAction(topic: string, message: string, details: MqttAction): void {
    const messageMap = this.mqttActions.get(topic) || new Map()
    const actionArray = messageMap.get(message) || []
    actionArray.push(details)
    messageMap.set(message, actionArray)
    this.mqttActions.set(topic, messageMap)
  }

  setupAccessory(accessory: PlatformAccessory, cameraConfig: CameraConfig): void {
    accessory.on(PlatformAccessoryEvent.IDENTIFY, () => {
      this.log.info('Identify requested.', accessory.displayName)
    })

    const accInfo = accessory.getService(this.api.hap.Service.AccessoryInformation)
    if (accInfo) {
      accInfo.setCharacteristic(this.api.hap.Characteristic.Manufacturer, cameraConfig.manufacturer || 'Homebridge')
      accInfo.setCharacteristic(this.api.hap.Characteristic.Model, cameraConfig.model || 'Camera FFmpeg')
      accInfo.setCharacteristic(this.api.hap.Characteristic.SerialNumber, cameraConfig.serialNumber || 'SerialNumber')
      accInfo.setCharacteristic(this.api.hap.Characteristic.FirmwareRevision, cameraConfig.firmwareRevision || version)
    }

    const motionSensor = accessory.getService(this.api.hap.Service.MotionSensor)
    const doorbell = accessory.getService(this.api.hap.Service.Doorbell)
    const doorbellTrigger = accessory.getServiceById(this.api.hap.Service.Switch, 'DoorbellTrigger')
    const motionTrigger = accessory.getServiceById(this.api.hap.Service.Switch, 'MotionTrigger')
    const doorbellSwitch = accessory.getServiceById(this.api.hap.Service.StatelessProgrammableSwitch, 'DoorbellSwitch')

    if (motionSensor) {
      accessory.removeService(motionSensor)
    }
    if (doorbell) {
      accessory.removeService(doorbell)
    }
    if (doorbellTrigger) {
      accessory.removeService(doorbellTrigger)
    }
    if (motionTrigger) {
      accessory.removeService(motionTrigger)
    }
    if (doorbellSwitch) {
      accessory.removeService(doorbellSwitch)
    }

    const delegate = new StreamingDelegate(this.log, cameraConfig, this.api, this.api.hap, accessory, this.config.videoProcessor)

    accessory.configureController(delegate.controller)

    if (cameraConfig.videoConfig?.prebuffer) {
      this.log.debug('Start prebuffering...', cameraConfig.name)
      if (delegate.recordingDelegate) {
        delegate.recordingDelegate.startPreBuffer()
      }
    }

    // add motion sensor after accessory.configureController. Secure Video creates it own linked motion service
    if (cameraConfig.motion) {
      this.log.debug('add motion stuff', cameraConfig.name)
      const motionSensor = new this.api.hap.Service.MotionSensor(cameraConfig.name)

      if (!accessory.getService(this.api.hap.Service.MotionSensor)) {
        accessory.addService(motionSensor)
      } else {
        this.log.debug('found motion sensor service', cameraConfig.name)
      }
      if (cameraConfig.switches) {
        const motionTrigger = new this.api.hap.Service.Switch(`${cameraConfig.name} Motion Trigger`, 'MotionTrigger')
        motionTrigger
          .getCharacteristic(this.api.hap.Characteristic.On)
          .on(CharacteristicEventTypes.SET, (state: CharacteristicValue, callback: CharacteristicSetCallback) => {
            this.motionHandler(accessory, state as boolean, 1)
            callback()
          })
        accessory.addService(motionTrigger)
      }

      // Setup FFmpeg-based motion detection if enabled
      if (cameraConfig.ffmpegMotionDetection && cameraConfig.videoConfig?.subSource) {
        this.startMotionDetection(accessory, cameraConfig)
      }
    }

    // add doorbell  after accessory.configureController. Secure Video creates it own linked doorbell service
    if (cameraConfig.doorbell) {
      const doorbell = new this.api.hap.Service.Doorbell(`${cameraConfig.name} Doorbell`)
      if (!accessory.getService(this.api.hap.Service.Doorbell)) {
        accessory.addService(doorbell)
      } else {
        this.log.debug('found doorbell sensor service', cameraConfig.name)
      }
      if (cameraConfig.switches) {
        const doorbellTrigger = new this.api.hap.Service.Switch(`${cameraConfig.name} Doorbell Trigger`, 'DoorbellTrigger')
        doorbellTrigger
          .getCharacteristic(this.api.hap.Characteristic.On)
          .on(CharacteristicEventTypes.SET, (state: CharacteristicValue, callback: CharacteristicSetCallback) => {
            this.doorbellHandler(accessory, state as boolean)
            callback()
          })
        accessory.addService(doorbellTrigger)
      }
    }
    /*
    for (let rtp of delegate.controller.streamManagements) {
      this.log.debug("StreamMngt: "+rtp.getService().getCharacteristic(this.api.hap.Characteristic.Active).value.toString());
    }
    this.log.debug("recMngt:"+ accessory.getService(this.api.hap.Service.CameraRecordingManagement).getCharacteristic(this.api.hap.Characteristic.Active).value.toString());
*/
    if (this.config.mqtt) {
      if (cameraConfig.mqtt) {
        if (cameraConfig.mqtt.motionTopic) {
          this.addMqttAction(cameraConfig.mqtt.motionTopic, cameraConfig.mqtt.motionMessage || cameraConfig.name!, { accessory, active: true, doorbell: false })
        }
        if (cameraConfig.mqtt.motionResetTopic) {
          this.addMqttAction(cameraConfig.mqtt.motionResetTopic, cameraConfig.mqtt.motionResetMessage || cameraConfig.name!, { accessory, active: false, doorbell: false })
        }
        if (cameraConfig.mqtt.doorbellTopic) {
          this.addMqttAction(cameraConfig.mqtt.doorbellTopic, cameraConfig.mqtt.doorbellMessage || cameraConfig.name!, { accessory, active: true, doorbell: true })
        }
      }
    }
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.log.info('Configuring cached bridged accessory...', accessory.displayName)

    const cameraConfig = this.cameraConfigs.get(accessory.UUID)

    if (cameraConfig) {
      this.setupAccessory(accessory, cameraConfig)
    }

    this.cachedAccessories.push(accessory)
  }

  private doorbellHandler(accessory: PlatformAccessory, active = true): AutomationReturn {
    const doorbell = accessory.getService(this.api.hap.Service.Doorbell)
    if (doorbell) {
      this.log.debug(`Switch doorbell ${active ? 'on.' : 'off.'}`, accessory.displayName)
      const timeout = this.doorbellTimers.get(accessory.UUID)
      if (timeout) {
        clearTimeout(timeout)
        this.doorbellTimers.delete(accessory.UUID)
      }
      const doorbellTrigger = accessory.getServiceById(this.api.hap.Service.Switch, 'DoorbellTrigger')
      if (active) {
        doorbell.updateCharacteristic(this.api.hap.Characteristic.ProgrammableSwitchEvent, this.api.hap.Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS)
        if (doorbellTrigger) {
          doorbellTrigger.updateCharacteristic(this.api.hap.Characteristic.On, true)
          let timeoutConfig = this.cameraConfigs.get(accessory.UUID)?.motionTimeout
          timeoutConfig = timeoutConfig && timeoutConfig > 0 ? timeoutConfig : 1
          const timer = setTimeout(() => {
            this.log.debug('Doorbell handler timeout.', accessory.displayName)
            this.doorbellTimers.delete(accessory.UUID)
            doorbellTrigger.updateCharacteristic(this.api.hap.Characteristic.On, false)
          }, timeoutConfig * 1000)
          this.doorbellTimers.set(accessory.UUID, timer)
        }
        return {
          error: false,
          message: 'Doorbell switched on.',
        }
      } else {
        if (doorbellTrigger) {
          doorbellTrigger.updateCharacteristic(this.api.hap.Characteristic.On, false)
        }
        return {
          error: false,
          message: 'Doorbell switched off.',
        }
      }
    } else {
      return {
        error: true,
        message: 'Doorbell is not enabled for this camera.',
      }
    }
  }

  private motionHandler(accessory: PlatformAccessory, active = true, minimumTimeout = 0): AutomationReturn {
    const motionSensor = accessory.getService(this.api.hap.Service.MotionSensor)
    if (motionSensor) {
      this.log.debug(`Switch motion detect ${active ? 'on.' : 'off.'}`, accessory.displayName)
      const timeout = this.motionTimers.get(accessory.UUID)
      if (timeout) {
        clearTimeout(timeout)
        this.motionTimers.delete(accessory.UUID)
      }
      const motionTrigger = accessory.getServiceById(this.api.hap.Service.Switch, 'MotionTrigger')
      const config = this.cameraConfigs.get(accessory.UUID)
      if (active) {
        motionSensor.updateCharacteristic(this.api.hap.Characteristic.MotionDetected, true)
        if (motionTrigger) {
          motionTrigger.updateCharacteristic(this.api.hap.Characteristic.On, true)
        }
        if (!timeout && config?.motionDoorbell) {
          this.doorbellHandler(accessory, true)
        }
        let timeoutConfig = config?.motionTimeout ?? 1
        if (timeoutConfig < minimumTimeout) {
          timeoutConfig = minimumTimeout
        }
        if (timeoutConfig > 0) {
          const timer = setTimeout(() => {
            this.log.debug('Motion handler timeout.', accessory.displayName)
            this.motionTimers.delete(accessory.UUID)
            motionSensor.updateCharacteristic(this.api.hap.Characteristic.MotionDetected, false)
            if (motionTrigger) {
              motionTrigger.updateCharacteristic(this.api.hap.Characteristic.On, false)
            }
          }, timeoutConfig * 1000)
          this.motionTimers.set(accessory.UUID, timer)
        }
        return {
          error: false,
          message: 'Motion switched on.',
          cooldownActive: !!timeout,
        }
      } else {
        motionSensor.updateCharacteristic(this.api.hap.Characteristic.MotionDetected, false)
        if (motionTrigger) {
          motionTrigger.updateCharacteristic(this.api.hap.Characteristic.On, false)
        }
        if (config?.motionDoorbell) {
          this.doorbellHandler(accessory, false)
        }
        return {
          error: false,
          message: 'Motion switched off.',
        }
      }
    } else {
      return {
        error: true,
        message: 'Motion is not enabled for this camera.',
      }
    }
  }

  private httpHandler(fullpath: string, name: string): AutomationReturn {
    const accessory = this.accessories.find((curAcc: PlatformAccessory) => {
      return curAcc.displayName === name
    })
    if (accessory) {
      const path = fullpath.split('/').filter(value => value.length > 0)
      switch (path[0]) {
        case 'motion':
          return this.motionHandler(accessory, path[1] !== 'reset')
          break
        case 'doorbell':
          return this.doorbellHandler(accessory)
          break
        default:
          return {
            error: true,
            message: `First directory level must be "motion" or "doorbell", got "${path[0]}".`,
          }
      }
    } else {
      return {
        error: true,
        message: `Camera "${name}" not found.`,
      }
    }
  }

  private startMotionDetection(accessory: PlatformAccessory, cameraConfig: CameraConfig): void {
    if (!cameraConfig.videoConfig?.subSource) {
      this.log.error('FFmpeg motion detection requires subSource to be configured', cameraConfig.name)
      return
    }

    const subSource = cameraConfig.videoConfig.subSource
    const cooldownSeconds = cameraConfig.motionTimeout ?? 15
    const sensitivityThreshold = cameraConfig.ffmpegMotionSensitivity ?? 0.03
    const videoProcessor = this.config.videoProcessor || 'ffmpeg'

    this.log.info(
      `Starting FFmpeg motion detection (sensitivity: ${sensitivityThreshold}, cooldown: ${cooldownSeconds}s)`,
      cameraConfig.name
    )

    const motionArgs = [
      '-hide_banner',
      '-loglevel',
      'info',
      '-rtsp_transport',
      'tcp',
      '-i',
      subSource,
      '-vf',
      `select='gt(scene,${sensitivityThreshold})',metadata=print`,
      '-an',
      '-f',
      'null',
      '-',
    ]

    const motionProcess = spawn(videoProcessor, motionArgs, { env })

    const stderr = readline.createInterface({
      input: motionProcess.stderr,
      terminal: false,
    })

    stderr.on('line', (line: string) => {
      const match = line.match(/scene_score=([0-9.]+)/)
      if (match) {
        const score = Number.parseFloat(match[1])
        if (score > sensitivityThreshold) {
          const now = Date.now()
          const info = this.motionDetectionProcesses.get(accessory.UUID)
          if (info && (!info.lastMotionTime || now - info.lastMotionTime > cooldownSeconds * 1000)) {
            info.lastMotionTime = now
            this.log.info(`Motion detected (score: ${score.toFixed(4)})`, cameraConfig.name)
            this.motionHandler(accessory, true)
          }
        }
      }
    })

    motionProcess.on('error', (error: Error) => {
      this.log.error(`FFmpeg motion detection process error: ${error.message}`, cameraConfig.name)
    })

    motionProcess.on('close', (code: number) => {
      this.log.warn(`FFmpeg motion detection exited with code ${code}, restarting in 10 seconds...`, cameraConfig.name)

      const info = this.motionDetectionProcesses.get(accessory.UUID)
      if (info) {
        if (info.restartTimeout) {
          clearTimeout(info.restartTimeout)
        }

        info.restartTimeout = setTimeout(() => {
          this.motionDetectionProcesses.delete(accessory.UUID)
          this.startMotionDetection(accessory, cameraConfig)
        }, 10000)
      }
    })

    this.motionDetectionProcesses.set(accessory.UUID, {
      process: motionProcess,
    })
  }

  private stopMotionDetection(accessory: PlatformAccessory): void {
    const info = this.motionDetectionProcesses.get(accessory.UUID)
    if (info) {
      if (info.restartTimeout) {
        clearTimeout(info.restartTimeout)
      }
      info.process.kill('SIGTERM')
      this.motionDetectionProcesses.delete(accessory.UUID)
    }
  }

  didFinishLaunching(): void {
    for (const [uuid, cameraConfig] of this.cameraConfigs) {
      const name = cameraConfig.name || `Camera ${this.cameraConfigs.size + 1}`
      const cachedAccessory = this.cachedAccessories.find((curAcc: PlatformAccessory) => curAcc.UUID === uuid)
      if (!cachedAccessory) {
        const accessory = new this.api.platformAccessory(name, uuid)
        this.log.info('Configuring unbridged accessory...', accessory.displayName)
        this.setupAccessory(accessory, cameraConfig)
        this.api.publishExternalAccessories(PLUGIN_NAME, [accessory])
        this.accessories.push(accessory)
      } else {
        this.accessories.push(cachedAccessory)
      }
    }

    if (this.config.mqtt) {
      const portmqtt = this.config.portmqtt || '1883'
      this.log.info('Setting up MQTT connection...')
      const client = mqtt.connect(`${(this.config.tlsmqtt ? 'mqtts://' : 'mqtt://') + this.config.mqtt}:${portmqtt}`, {
        username: this.config.usermqtt,
        password: this.config.passmqtt,
      })
      // The client retries every second; log each new problem once instead of every retry.
      let lastMqttError: string | undefined
      client.on('error', (error: Error) => {
        if (error.message !== lastMqttError) {
          lastMqttError = error.message
          this.log.error(`MQTT error: ${error.message}`)
        }
      })
      client.on('connect', () => {
        lastMqttError = undefined
        this.log.info('MQTT connected.')
        for (const [topic] of this.mqttActions) {
          this.log.debug(`Subscribing to MQTT topic: ${topic}`)
          client.subscribe(topic)
        }
      })
      client.on('message', (topic: string, message: Buffer) => {
        const messageMap = this.mqttActions.get(topic)
        if (messageMap) {
          const actionArray = messageMap.get(message.toString())
          if (actionArray) {
            for (const action of actionArray) {
              if (action.doorbell) {
                this.doorbellHandler(action.accessory, action.active)
              } else {
                this.motionHandler(action.accessory, action.active)
              }
            }
          }
        }
      })
    }
    if (this.config.porthttp) {
      this.log.info(`Setting up ${this.config.localhttp ? 'localhost-only ' : ''
      }HTTP server on port ${this.config.porthttp}...`)
      if (!this.config.localhttp && !this.config.tokenhttp) {
        this.log.warn('The HTTP server accepts requests from every device on your network. Set an HTTP token '
          + '(tokenhttp) to require it in each request, or turn on HTTP Localhost Only if only this computer sends requests.')
      }
      const server = http.createServer()
      const hostname = this.config.localhttp ? 'localhost' : undefined
      server.on('error', (error: Error) => {
        this.log.error(`HTTP server error: ${error.message}`)
      })
      server.listen(this.config.porthttp, hostname)
      server.on('request', (request: http.IncomingMessage, response: http.ServerResponse) => {
        const send = (status: number, results: AutomationReturn, headers: http.OutgoingHttpHeaders = {}): void => {
          response.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            ...headers,
          })
          response.end(JSON.stringify(results))
        }

        // Read and drop any body, up to a limit.
        let bodyBytes = 0
        request.on('data', (chunk: Buffer) => {
          bodyBytes += chunk.length
          if (bodyBytes > MAX_HTTP_BODY_BYTES) {
            request.destroy()
          }
        })
        request.on('error', () => {})

        if (request.method !== 'GET' && request.method !== 'POST') {
          send(405, { error: true, message: 'Only GET and POST are supported.' }, { Allow: 'GET, POST' })
          return
        }
        // A request without a Host header did not come from a browser, so only check one that is there.
        if (this.config.localhttp && request.headers.host !== undefined && !isLoopbackHost(request.headers.host)) {
          send(403, { error: true, message: 'Requests must be sent to localhost.' })
          return
        }

        const parsed = request.url ? parseAutomationUrl(request.url) : undefined
        if (this.config.tokenhttp) {
          const authorization = request.headers.authorization
          const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined
          if (!tokenMatches(this.config.tokenhttp, parsed?.token ?? bearer)) {
            send(401, { error: true, message: 'Missing or wrong token.' })
            return
          }
        }

        const results: AutomationReturn = parsed
          ? this.httpHandler(parsed.path, parsed.name)
          : { error: true, message: 'Malformed URL.' }
        send(results.error ? 500 : 200, results)
      })
    }

    this.cachedAccessories.forEach((accessory: PlatformAccessory) => {
      const cameraConfig = this.cameraConfigs.get(accessory.UUID)
      if (!cameraConfig) {
        this.log.info('Removing bridged accessory...', accessory.displayName)
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
      }
    })
  }
}
