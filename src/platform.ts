import type { Buffer } from 'node:buffer'

import type { API, CharacteristicSetCallback, CharacteristicValue, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge'
import type { MqttClient } from 'mqtt'

import type { CameraEvents, EventSource } from './automation/cameraEvents.js'
import type { ProvenStore } from './automation/motionEnd.js'
import type { CameraDetails, DetailKey } from './cameraDetails.js'
import type { DetailsStore } from './cameraDetailsStore.js'
import type { TalkbackProblem } from './config/talkback.js'
import type { CameraIssue, CameraIssueCode } from './config/validate.js'
import type { AutomationReturn, CameraConfig, FfmpegPlatformConfig, MqttAction } from './settings.js'

import { createHash, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import process from 'node:process'

import { APIEvent, CharacteristicEventTypes, PlatformAccessoryEvent } from 'homebridge'
import { RE2JS } from 're2js'

import { fileProvenStore } from './automation/motionEnd.js'
import { OnvifEventSource, wantsOnvifEvents } from './automation/onvifEventSource.js'
import { cameraLink, defaultDetails, DETAIL_KEYS, detailsFromOnvif, firmwareRevision, sameDetails, settingsDetails, shownDetails } from './cameraDetails.js'
import { fileDetailsStore, memoryDetailsStore } from './cameraDetailsStore.js'
import { CameraStatusKeeper } from './cameraStatus.js'
import { homekitFormOf, modernPlan } from './config/modernForm.js'
import { BROKEN_RUNS, tcpMayHelp } from './config/sourceParser.js'
import { talkbackRoute } from './config/talkback.js'
import { checkCameras } from './config/validate.js'
import { capabilitiesNotice, ffmpegCapabilities, knownCapabilities } from './ffmpeg/capabilities.js'
import { probeFfmpeg } from './ffmpeg/probe.js'
import { softwareVideoFilters, writtenVideoFilters } from './ffmpeg/videoFilters.js'
import { FfmpegRun, killFfmpegAtExit, stopAllFfmpeg } from './ffmpegRunner.js'
import { Logger } from './logger.js'
import { ModernCamera } from './modern/camera.js'
import { missingForModernCamera, modernHap } from './modern/gate.js'
import { inUseMessage, refusalMessage, refusedByHapMessage, TALKBACK_NEEDS_FFMPEG_5, tierInUseMessage, tierProblemMessage, unsupportedMessage, VIDEO_FILTER_NOT_APPLIED, VIDEO_FILTER_SNAPSHOTS_ONLY } from './modern/messages.js'
import { mqttConnection } from './mqttConnection.js'
import { OnvifStartupLookup, wantsOnvifSnapshot } from './onvif/snapshotLookup.js'
import { mayCarryImage, postedJpeg, readBody } from './postedImage.js'
import { RUNTIME_FACTS_SCHEMA, runtimeFactsPath, writeRuntimeFacts } from './runtimeFacts.js'
import { bundledFfmpeg, ffmpegPathString, getVersion, missingBundledFfmpegNotice, PLATFORM_NAME, PLUGIN_NAME, withInputOptions } from './settings.js'
import { StreamingDelegate } from './streamingDelegate.js'

const version = getVersion()

/** How the log names each of the Home app's details. */
const DETAIL_NAMES: Record<DetailKey, string> = {
  manufacturer: 'manufacturer',
  model: 'model',
  serialNumber: 'serial number',
  firmwareRevision: 'firmware',
}

/**
 * Whether the plugin asks a camera for its details for the Home app: a camera linked to ONVIF whose
 * settings leave any of them empty.
 */
export function wantsOnvifDetails(cameraConfig: CameraConfig): boolean {
  const set = settingsDetails(cameraConfig as Record<string, unknown>)
  return cameraLink(cameraConfig.onvif) !== undefined && DETAIL_KEYS.some(key => set[key] === undefined)
}

// Automation requests need no body. Cameras may still POST their own event data; drop anything larger.
const MAX_HTTP_BODY_BYTES = 64 * 1024

// Why a talkback block cannot be used, as the log says it.
const TALKBACK_UNUSABLE: Record<Exclude<TalkbackProblem, 'unknown-type'>, string> = {
  'not-object': 'The talkback setting is not an object. Talking back is off.',
  'no-host': 'talkback has no host to talk to, and the stream address in source names none. Set talkback.host. Talking back is off.',
  'not-rtsp': 'talkback type onvif talks over the stream address in source, which must start with rtsp://. Talking back is off.',
}

// What the log says about each problem the start-up check finds in a camera's settings.
const CAMERA_ISSUES: Record<CameraIssueCode, (issue: CameraIssue) => string> = {
  nameMissing: issue => `One of your cameras has no name configured. It is named "${issue.detail}".`,
  videoConfigMissing: () => 'The videoConfig section is missing from the config. This camera will be skipped.',
  sourceMissing: () => 'There is no source configured for this camera. This camera will be skipped.',
  sourceWithoutInput: () => 'The source for this camera is missing "-i", it is likely misconfigured.',
  stillImageWithoutInput: () => 'The stillImageSource for this camera is missing "-i", it is likely misconfigured.',
  videoFilterWithCopy: () => 'A videoFilter is defined, but the copy vcodec is being used. This will be ignored.',
  acodecUnsupported: issue => `acodec "${issue.detail}" is not supported. Live audio uses libfdk_aac; set libopus for Opus.`,
  recordingWithoutTrigger: () => 'HomeKit Secure Video records only when the motion sensor or the doorbell is triggered. '
    + 'Turn on motion or doorbell for this camera, and a way to trigger it, such as MQTT, HTTP or FFmpeg motion detection.',
  prebufferWithoutRecording: () => 'prebuffer only works with recording, which is off for this camera.',
  recordingCopyWithoutRecording: () => 'recordingCopy only works with recording, which is off for this camera.',
  recordingCopyWithFilter: () => 'recordingCopy has no effect with the videoFilter of this camera: its recordings are converted, so that the filter applies to them.',
  nameDuplicate: () => 'Multiple cameras are configured with this name. Duplicate cameras will be skipped.',
  onvifNotObject: () => 'The onvif setting is not an object. ONVIF is not used for this camera.',
  onvifAddressInvalid: () => 'onvif.address is not the camera\'s ONVIF address, such as http://192.168.1.21/onvif/device_service. ONVIF is not used for this camera.',
  onvifEventsWithoutTrigger: () => 'onvif.events is on, but neither motion nor doorbell is on for this camera, so its events change nothing.',
  onvifMotionEndUnknown: issue => `onvif.motion.end "${issue.detail}" is not one of auto, camera or timer. auto is used.`,
  onvifMotionHoldInvalid: issue => `onvif.motion.hold "${issue.detail}" is not a number of seconds above 0. 30 seconds are used.`,
  onvifMotionJoinInvalid: issue => `onvif.motion.join "${issue.detail}" is not a number of seconds, 0 or more. 10 seconds are used.`,
  onvifTopicsInvalid: issue => `${issue.detail} is not a list of rules, each with a topic. The built-in rules are used.`,
  talkbackIgnored: () => 'Both returnAudioTarget and talkback are set. Talking back uses returnAudioTarget; talkback is ignored.',
  talkbackTypeUnknown: issue => `talkback.type "${issue.detail}" is not one of onvif, tplink, tplink-streamd or hikvision. Talking back is off.`,
  talkbackUnusable: issue => TALKBACK_UNUSABLE[issue.detail as keyof typeof TALKBACK_UNUSABLE] ?? 'talkback cannot be used. Talking back is off.',
}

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
 * Compiles a regular expression for MQTT messages. RE2 syntax runs in time linear in the message,
 * so no message, whoever publishes it, can make a pattern take long. Returns the parse error for
 * an invalid pattern.
 */
export function compileMessagePattern(pattern: string): RE2JS | Error {
  try {
    return RE2JS.compile(pattern)
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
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

// FFmpeg motion detection: the sensitivity range offered in the settings, and how a failing
// FFmpeg is restarted: after 10 seconds, doubling up to 5 minutes while it keeps failing.
const MOTION_SENSITIVITY_MIN = 0.01
const MOTION_SENSITIVITY_MAX = 0.1
const MOTION_SENSITIVITY_DEFAULT = 0.03
const MOTION_RESTART_DELAY = 10 * 1000
const MOTION_MAX_RESTART_DELAY = 5 * 60 * 1000
const MOTION_HEALTHY_RUN = 60 * 1000
// Restart FFmpeg when it decodes no picture for this long. After each time it does, it gets twice as
// long, up to MOTION_MAX_RESTART_DELAY, for a camera whose keyframes are far apart.
const MOTION_STALL_TIMEOUT = 30 * 1000

interface MotionDetectionInfo {
  process?: FfmpegRun
  restartTimeout?: NodeJS.Timeout
  lastMotionTime?: number
  restartDelay: number
  stallTimeout: number
}

/**
 * How long setting up the cameras waits for FFmpeg to say what it can do, when a camera needs to
 * know: as long as the question takes on a busy computer, and no longer than a program that does
 * not answer would hold up the rest.
 */
export const CAPABILITIES_WAIT = 3000

export class FfmpegPlatform implements DynamicPlatformPlugin {
  private readonly log: Logger
  private readonly api: API
  private readonly config: FfmpegPlatformConfig
  private readonly cameraConfigs: Map<string, CameraConfig> = new Map()
  /** How each camera is doing, for the settings page. */
  private readonly status: CameraStatusKeeper
  private readonly cachedAccessories: Array<PlatformAccessory> = []
  /** Cached accessories whose camera is set up once FFmpeg has said what it can do. */
  private readonly waitingForFfmpeg: Array<{ accessory: PlatformAccessory, cameraConfig: CameraConfig }> = []
  private readonly accessories: Array<PlatformAccessory> = []
  private readonly motionTimers: Map<string, NodeJS.Timeout> = new Map()
  private readonly doorbellTimers: Map<string, NodeJS.Timeout> = new Map()
  /** The cameras' own event sources, such as ONVIF, that run until shutdown. */
  private readonly eventSources: Array<EventSource> = []
  /** The cameras whose motion an event source holds on until it ends it, past motionTimeout. */
  private readonly heldMotion: Set<string> = new Set()
  private readonly mqttActions: Map<string, {
    messageMap: Map<string, Array<MqttAction>> | undefined
    reMap: Map<RE2JS, Array<MqttAction>> | undefined
  }> = new Map()

  private readonly motionDetectionProcesses: Map<string, MotionDetectionInfo> = new Map()
  private shuttingDown = false
  private mqttClient?: MqttClient
  // The state last published to each streaming topic, ON or OFF.
  private readonly streamingStates: Map<string, string> = new Map()
  /** Each camera's delegate in the standard form, or the camera in HomeKit's newer form. */
  private readonly delegates: Map<string, Pick<StreamingDelegate, 'useSnapshot' | 'snapshots'>> = new Map()
  /** What the plugin asks cameras linked to ONVIF at start-up: their snapshot address and their details. */
  private readonly snapshotLookups: Array<OnvifStartupLookup> = []
  /** What cameras reported of themselves through ONVIF, kept across restarts; made when first needed. */
  private detailsStore?: DetailsStore
  private warnedAboutPostedImages = false
  private httpServer?: http.Server

  constructor(log: Logging, config: PlatformConfig, api: API) {
    this.log = new Logger(log)
    this.api = api
    this.config = config as FfmpegPlatformConfig
    this.status = new CameraStatusKeeper(this.api.user?.storagePath?.(), error => this.log.debug(`Could not write the cameras' status: ${error.message}`))

    const checked = checkCameras(Array.isArray(this.config.cameras) ? this.config.cameras : [])
    this.config.cameras?.forEach((cameraConfig: CameraConfig, index: number) => {
      const { name, issues } = checked[index]
      cameraConfig.name = name
      for (const issue of issues) {
        const message = CAMERA_ISSUES[issue.code](issue)
        if (issue.code === 'videoConfigMissing' || issue.code === 'sourceMissing') {
          this.log.error(message, name)
        } else if (issue.code === 'nameMissing') {
          this.log.warn(message)
        } else if (issue.code === 'talkbackIgnored') {
          this.log.info(message, name)
        } else {
          this.log.warn(message, name)
        }
      }
      if (!issues.some(issue => issue.skipsCamera)) {
        this.cameraConfigs.set(this.api.hap.uuid.generate(name), cameraConfig)
      }
    })

    const ffmpegNotice = missingBundledFfmpegNotice(bundledFfmpeg, this.config.videoProcessor)
    if (ffmpegNotice) {
      this.log.warn(ffmpegNotice)
    }
    // Asked once, at start-up: an older FFmpeg than the one that comes with the plugin gets other
    // arguments in places, and the log says so.
    void ffmpegCapabilities(this.config.videoProcessor || ffmpegPathString).then((capabilities) => {
      const notice = capabilitiesNotice(capabilities)
      if (notice) {
        this.log.info(notice)
      }
    })

    api.on(APIEvent.DID_FINISH_LAUNCHING, this.didFinishLaunching.bind(this))
    // No FFmpeg may outlive Homebridge, even one that ignores the request to stop at shutdown.
    killFfmpegAtExit()
    api.on(APIEvent.SHUTDOWN, () => {
      this.shuttingDown = true
      for (const uuid of this.motionDetectionProcesses.keys()) {
        this.stopMotionDetection(uuid)
      }
      // Whatever else is still running, such as a snapshot being fetched.
      stopAllFfmpeg()
      // Without this, Homebridge waits for the open connections before it can exit.
      this.mqttClient?.end(true)
      this.httpServer?.close()
      this.httpServer?.closeAllConnections()
      // Each ends its pull point on the camera, so that the camera does not keep it for nothing.
      for (const source of this.eventSources.splice(0)) {
        void source.stop()
      }
      for (const lookup of this.snapshotLookups.splice(0)) {
        void lookup.stop()
      }
      for (const timer of [...this.motionTimers.values(), ...this.doorbellTimers.values()]) {
        clearTimeout(timer)
      }
      this.status.stop()
    })
  }

  addMqttAction(topic: string, message: string | RE2JS, details: MqttAction): void {
    let { messageMap, reMap } = this.mqttActions.get(topic) || { messageMap: undefined, reMap: undefined }
    let actionArray

    if (typeof message === 'string') {
      actionArray = messageMap?.get(message) || []
      messageMap = messageMap || new Map()
      actionArray.push(details)
      messageMap.set(message, actionArray)
    } else { // Regular expression
      actionArray = reMap?.get(message) || []
      reMap = reMap || new Map()
      actionArray.push(details)
      reMap.set(message, actionArray)
    }
    this.mqttActions.set(topic, { messageMap, reMap })
  }

  handleMqttMessage(topic: string, message: string): void {
    const { messageMap, reMap } = this.mqttActions.get(topic) || { messageMap: undefined, reMap: undefined }
    const actions = [...(messageMap?.get(message) ?? [])]
    for (const [pattern, actionArray] of reMap ?? []) {
      if (pattern.matcher(message).find()) {
        actions.push(...actionArray)
      }
    }
    for (const action of actions) {
      if (action.doorbell) {
        this.doorbellHandler(action.accessory, action.active)
      } else {
        this.motionHandler(action.accessory, action.active)
      }
    }
  }

  /** Where the plugin keeps what cameras reported of themselves; in memory without a storage folder. */
  private details(): DetailsStore {
    if (!this.detailsStore) {
      const storagePath = this.api.user?.storagePath?.()
      this.detailsStore = storagePath
        ? fileDetailsStore(storagePath, error => this.log.debug(`Could not write the cameras' details: ${error.message}`))
        : memoryDetailsStore()
    }
    return this.detailsStore
  }

  /**
   * The Home app's details of a camera: each from the settings, else from what the camera last
   * reported through ONVIF at the link its settings name, else the plugin's default.
   */
  private showDetails(accessory: PlatformAccessory, cameraConfig: CameraConfig, reported?: CameraDetails): void {
    const accInfo = accessory.getService(this.api.hap.Service.AccessoryInformation)
    if (!accInfo) {
      return
    }
    const link = cameraLink(cameraConfig.onvif)
    const camera = reported ?? (link && cameraConfig.name ? this.details().read(cameraConfig.name, link) : undefined)
    const shown = shownDetails(settingsDetails(cameraConfig as Record<string, unknown>), camera, defaultDetails(version))
    const { Manufacturer, Model, SerialNumber, FirmwareRevision } = this.api.hap.Characteristic
    accInfo.updateCharacteristic(Manufacturer, shown.manufacturer.value)
    accInfo.updateCharacteristic(Model, shown.model.value)
    accInfo.updateCharacteristic(SerialNumber, shown.serialNumber.value)
    accInfo.updateCharacteristic(FirmwareRevision, shown.firmwareRevision.value)
  }

  /**
   * What a camera said of itself when the plugin signed in to it through ONVIF: kept for the next
   * start, and shown in the Home app at once for each detail the settings leave empty. Said again
   * as it was, it changes nothing and logs nothing.
   */
  private heardDetails(accessory: PlatformAccessory, cameraConfig: CameraConfig, device: Parameters<typeof detailsFromOnvif>[0]): void {
    const link = cameraLink(cameraConfig.onvif)
    const name = cameraConfig.name
    if (!link || !name || this.shuttingDown) {
      return
    }
    const reported = detailsFromOnvif(device)
    if (sameDetails(this.details().read(name, link), reported)) {
      return
    }
    this.details().write(name, link, reported)
    this.showDetails(accessory, cameraConfig, reported)
    const set = settingsDetails(cameraConfig as Record<string, unknown>)
    const followed = DETAIL_KEYS.filter(key => reported[key] !== undefined && set[key] === undefined)
    if (followed.length > 0) {
      this.log.info(`The Home app shows what the camera reports through ONVIF: ${followed.map(key => `${DETAIL_NAMES[key]} ${reported[key]}`).join(', ')}.`, name)
    }
    const kept = DETAIL_KEYS.filter(key => reported[key] !== undefined && set[key] !== undefined && set[key] !== reported[key])
    if (kept.length > 0) {
      this.log.debug(`The settings' ${kept.map(key => `${DETAIL_NAMES[key]} ${set[key]}`).join(', ')} stay, where the camera reports ${kept.map(key => reported[key]).join(', ')}.`, name, cameraConfig.videoConfig?.debug)
    }
    const firmware = typeof device.firmwareVersion === 'string' ? device.firmwareVersion.trim() : ''
    if (firmware !== '' && firmwareRevision(firmware) !== firmware) {
      this.log.debug(`The camera gives its firmware as "${firmware}"; the Home app takes a version such as 1.2.3, so it shows ${reported.firmwareRevision ?? 'none of it'}.`, name, cameraConfig.videoConfig?.debug)
    }
  }

  addMqttActions(accessory: PlatformAccessory, cameraConfig: CameraConfig): void {
    const mqttConfig = cameraConfig.mqtt ?? {}
    const add = (topic: string | undefined, message: string | undefined, pattern: string | undefined, setting: string, details: MqttAction): void => {
      if (!topic) {
        return
      }
      if (pattern) {
        const compiled = compileMessagePattern(pattern)
        if (!(compiled instanceof Error)) {
          this.addMqttAction(topic, compiled, details)
          return
        }
        this.log.warn(`${setting} is not a valid regular expression (${compiled.message}). Matching the ${message ? 'exact message' : 'camera name'} instead.`, cameraConfig.name)
      }
      this.addMqttAction(topic, message || cameraConfig.name!, details)
    }
    add(mqttConfig.motionTopic, mqttConfig.motionMessage, mqttConfig.motionMessageRegExp, 'motionMessageRegExp', { accessory, active: true, doorbell: false })
    add(mqttConfig.motionResetTopic, mqttConfig.motionResetMessage, mqttConfig.motionResetMessageRegExp, 'motionResetMessageRegExp', { accessory, active: false, doorbell: false })
    add(mqttConfig.doorbellTopic, mqttConfig.doorbellMessage, mqttConfig.doorbellMessageRegExp, 'doorbellMessageRegExp', { accessory, active: true, doorbell: true })
  }

  setupAccessory(accessory: PlatformAccessory, cameraConfig: CameraConfig): void {
    accessory.on(PlatformAccessoryEvent.IDENTIFY, () => {
      this.log.info('Identify requested.', accessory.displayName)
    })

    this.showDetails(accessory, cameraConfig)

    const motionSensor = this.motionSensor(accessory, cameraConfig)
    const doorbell = accessory.getService(this.api.hap.Service.Doorbell)
    const doorbellTrigger = accessory.getServiceById(this.api.hap.Service.Switch, 'DoorbellTrigger')
    const motionTrigger = accessory.getServiceById(this.api.hap.Service.Switch, 'MotionTrigger')
    const doorbellSwitch = accessory.getServiceById(this.api.hap.Service.StatelessProgrammableSwitch, 'DoorbellSwitch')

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

    const modern = homekitFormOf(cameraConfig) === 'modern' ? this.modernCamera(accessory, cameraConfig, motionSensor) : undefined
    if (modern) {
      this.delegates.set(accessory.UUID, modern)
      modern.snapshots.onAnswer = this.status.camera(cameraConfig.name!).snapshot
      this.publishStreaming(modern, cameraConfig)
    } else {
      const delegate = new StreamingDelegate(this.log, cameraConfig, this.api, this.api.hap, accessory, this.config.videoProcessor, motionSensor)

      accessory.configureController(delegate.controller)
      this.delegates.set(accessory.UUID, delegate)

      this.publishStreaming(delegate, cameraConfig)
      this.reportStatus(delegate, cameraConfig)

      // The prebuffer runs while recording is on in the Home app.
      delegate.recordingDelegate?.startPreBufferIfRecording()
    }

    if (cameraConfig.motion) {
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
      if (cameraConfig.ffmpegMotionDetection) {
        if (cameraConfig.videoConfig?.subSource) {
          this.startMotionDetection(accessory, cameraConfig)
        } else {
          this.log.warn('FFmpeg motion detection needs subSource, the camera\'s low-resolution stream. It is not started.', cameraConfig.name)
        }
      }
    } else if (cameraConfig.ffmpegMotionDetection) {
      this.log.warn('FFmpeg motion detection needs the motion sensor; turn on "motion" for this camera. It is not started.', cameraConfig.name)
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
    if (this.config.mqtt && cameraConfig.mqtt) {
      this.addMqttActions(accessory, cameraConfig)
    }
  }

  /**
   * The camera in HomeKit's newer form, configured on its accessory, when it asks for the form and
   * can take it: the running HAP-NodeJS has the form, the camera's config gives at least one tier
   * and a motion sensor or a doorbell, and HAP-NodeJS takes the camera. Otherwise nothing, with why
   * in the log, and the camera is set up in the standard form, on the same accessory.
   */
  private modernCamera(accessory: PlatformAccessory, cameraConfig: CameraConfig, motionSensor?: Service): ModernCamera | undefined {
    const name = cameraConfig.name
    const hap = modernHap(this.api.hap)
    if (!hap) {
      this.log.warn(unsupportedMessage(this.api.hap.HAPLibraryVersion?.(), missingForModernCamera(this.api.hap)), name)
      return undefined
    }
    const plan = modernPlan(cameraConfig)
    for (const problem of plan.problems) {
      this.log.warn(tierProblemMessage(problem), name)
    }
    if (plan.refusal) {
      this.log.warn(refusalMessage(plan.refusal), name)
      return undefined
    }
    // A doorbell camera's controller takes the doorbell, which goes on the accessory first.
    const doorbell = cameraConfig.doorbell ? accessory.addService(new this.api.hap.Service.Doorbell(`${name} Doorbell`)) : undefined
    let camera: ModernCamera | undefined
    try {
      camera = new ModernCamera({
        log: this.log,
        cameraConfig,
        hap,
        accessory,
        videoProcessor: this.config.videoProcessor || ffmpegPathString,
        tiers: plan.tiers,
        motionSensor,
        doorbell,
      })
      camera.start()
      accessory.configureController(camera.controller as unknown as Parameters<PlatformAccessory['configureController']>[0])
    } catch (error) {
      camera?.stop()
      if (doorbell) {
        accessory.removeService(doorbell)
      }
      this.log.warn(refusedByHapMessage(error), name)
      return undefined
    }
    const modern = camera
    this.api.on(APIEvent.SHUTDOWN, () => modern.stop())
    this.log.info(inUseMessage(plan.tiers.length, modern.talkback, modern.talkbackNeedsNewerFfmpeg), name)
    if (modern.talkbackNeedsNewerFfmpeg) {
      this.log.warn(TALKBACK_NEEDS_FFMPEG_5, name)
    }
    for (const tier of plan.tiers) {
      this.log.info(tierInUseMessage(tier), name)
    }
    const videoFilter = cameraConfig.videoConfig?.videoFilter
    if (writtenVideoFilters(videoFilter)) {
      this.log.warn(softwareVideoFilters(videoFilter) ? VIDEO_FILTER_SNAPSHOTS_ONLY : VIDEO_FILTER_NOT_APPLIED, name)
    }
    return camera
  }

  /**
   * The camera's motion sensor, when it has one, on the accessory before its camera controller is
   * configured: the controller links it to recording, so HomeKit Secure Video records at its motion,
   * and shows it inactive while the camera is switched off in the Home app. A sensor the accessory
   * already has, from Homebridge's cache, is kept as it is: the same service, with the same type,
   * no subtype and the same name, keeps its place in HomeKit and the automations that use it. Its
   * motion is cleared, as a new sensor's is. A camera whose motion is turned off loses its sensor.
   */
  private motionSensor(accessory: PlatformAccessory, cameraConfig: CameraConfig): Service | undefined {
    const cached = accessory.getService(this.api.hap.Service.MotionSensor)
    if (!cameraConfig.motion) {
      if (cached) {
        accessory.removeService(cached)
      }
      return undefined
    }
    if (cached) {
      cached.updateCharacteristic(this.api.hap.Characteristic.MotionDetected, false)
      return cached
    }
    return accessory.addService(new this.api.hap.Service.MotionSensor(cameraConfig.name))
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.log.info('Configuring cached bridged accessory...', accessory.displayName)

    const cameraConfig = this.cameraConfigs.get(accessory.UUID)

    if (cameraConfig && this.needsFfmpegAnswer(cameraConfig)) {
      this.waitingForFfmpeg.push({ accessory, cameraConfig })
    } else if (cameraConfig) {
      this.setupAccessory(accessory, cameraConfig)
    }

    this.cachedAccessories.push(accessory)
  }

  /**
   * Whether setting up a camera must wait for FFmpeg to say what it can do: one in HomeKit's newer
   * form that talks back through FFmpeg, whose speaker in HomeKit depends on it and cannot be added
   * or taken away later, while FFmpeg has not answered yet.
   */
  private needsFfmpegAnswer(cameraConfig: CameraConfig): boolean {
    if (homekitFormOf(cameraConfig) !== 'modern' || !modernHap(this.api.hap)) {
      return false
    }
    const way = talkbackRoute(cameraConfig).way
    return (way === 'ffmpeg' || way === 'built-in') && knownCapabilities(this.config.videoProcessor || ffmpegPathString) === undefined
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
        this.status.camera(this.cameraConfigs.get(accessory.UUID)?.name ?? accessory.displayName).doorbell()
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

  /** The camera's sensors, as an event source such as ONVIF reaches them. */
  cameraEvents(accessory: PlatformAccessory): CameraEvents {
    return {
      name: accessory.displayName,
      reportMotion: (active, report) => {
        this.motionHandler(accessory, active, 0, report?.hold === true)
      },
      ringDoorbell: () => {
        this.doorbellHandler(accessory, true)
      },
    }
  }

  /**
   * Motion on or off. motionTimeout, or `minimumTimeout` when that is longer, turns it off again;
   * with `hold`, the caller turns it off itself and motionTimeout does not apply.
   */
  private motionHandler(accessory: PlatformAccessory, active = true, minimumTimeout = 0, hold = false): AutomationReturn {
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
      const held = this.heldMotion.has(accessory.UUID)
      if (active) {
        motionSensor.updateCharacteristic(this.api.hap.Characteristic.MotionDetected, true)
        if (motionTrigger) {
          motionTrigger.updateCharacteristic(this.api.hap.Characteristic.On, true)
        }
        if (!timeout && !held) {
          this.status.camera(config?.name ?? accessory.displayName).motion()
          if (config?.motionDoorbell) {
            this.doorbellHandler(accessory, true)
          }
        }
        if (hold) {
          this.heldMotion.add(accessory.UUID)
        } else {
          this.heldMotion.delete(accessory.UUID)
        }
        let timeoutConfig = config?.motionTimeout ?? 1
        if (timeoutConfig < minimumTimeout) {
          timeoutConfig = minimumTimeout
        }
        if (timeoutConfig > 0 && !hold) {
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
        this.heldMotion.delete(accessory.UUID)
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
    if (!cameraConfig.videoConfig?.subSource || this.shuttingDown) {
      return
    }
    // setupAccessory() can run more than once; keep a single FFmpeg per camera.
    const existing = this.motionDetectionProcesses.get(accessory.UUID)
    if (existing?.process) {
      return
    }
    const info: MotionDetectionInfo = existing ?? { restartDelay: MOTION_RESTART_DELAY, stallTimeout: MOTION_STALL_TIMEOUT }
    info.restartTimeout = undefined

    const subSourceArgs = cameraConfig.videoConfig.subSource.split(/\s+/).filter(arg => arg.length > 0)
    const cooldownSeconds = cameraConfig.motionTimeout ?? 15
    let sensitivityThreshold = Number(cameraConfig.ffmpegMotionSensitivity ?? MOTION_SENSITIVITY_DEFAULT)
    if (!Number.isFinite(sensitivityThreshold)) {
      sensitivityThreshold = MOTION_SENSITIVITY_DEFAULT
    }
    const clamped = Math.min(Math.max(sensitivityThreshold, MOTION_SENSITIVITY_MIN), MOTION_SENSITIVITY_MAX)
    if (clamped !== sensitivityThreshold) {
      this.log.warn(`ffmpegMotionSensitivity must be between ${MOTION_SENSITIVITY_MIN} and ${MOTION_SENSITIVITY_MAX}. Using ${clamped}.`, cameraConfig.name)
      sensitivityThreshold = clamped
    }
    const videoProcessor = this.config.videoProcessor || ffmpegPathString

    this.log.info(
      `Starting FFmpeg motion detection (sensitivity: ${sensitivityThreshold}, cooldown: ${cooldownSeconds}s). `
      + 'It decodes the camera stream all the time; the camera\'s own motion events cost far less.',
      cameraConfig.name,
    )

    const motionArgs = [
      // Decode only the keyframes: most of the CPU saved, for a delay of up to one keyframe interval.
      ...withInputOptions(subSourceArgs, ['-skip_frame', 'nokey']),
      '-hide_banner',
      '-nostats',
      // The scene scores are printed at the info level; the level tag tells them from errors.
      '-loglevel',
      'level+info',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      // Every keyframe's score is printed, not only motion's: the lines also show that the camera
      // still sends video, as it can stop without closing the connection.
      `select='gte(scene,0)',metadata=print`,
      '-f',
      'null',
      '-',
    ]

    const startTime = Date.now()
    let lastMessage: string | undefined
    let lastPicture = startTime
    let stalled: string | undefined
    const onStderrLine = (line: string): void => {
      const match = line.match(/scene_score=([0-9.]+)/)
      if (match) {
        lastPicture = Date.now()
        const score = Number.parseFloat(match[1])
        if (score > sensitivityThreshold) {
          const now = Date.now()
          if (!info.lastMotionTime || now - info.lastMotionTime > cooldownSeconds * 1000) {
            info.lastMotionTime = now
            this.log.info(`Motion detected (score: ${score.toFixed(4)})`, cameraConfig.name)
            // FFmpeg never reports the end of motion, so the sensor must reset itself even when motionTimeout is 0.
            this.motionHandler(accessory, true, 1)
          }
        }
      } else {
        // Keep the last warning or error, to explain why FFmpeg stopped.
        const problem = /\[(?:warning|error|fatal|panic)\]\s*(\S.*)$/.exec(line)
        if (problem) {
          lastMessage = problem[1].trim()
        }
      }
    }
    const motionProcess = new FfmpegRun({ path: videoProcessor, args: motionArgs, stdout: false, onStderrLine })
    info.process = motionProcess
    this.motionDetectionProcesses.set(accessory.UUID, info)

    const watchdog = setInterval(() => {
      if (!stalled && !motionProcess.stopping && Date.now() - lastPicture > info.stallTimeout) {
        stalled = `got no picture for ${info.stallTimeout / 1000} seconds`
        info.stallTimeout = Math.min(info.stallTimeout * 2, MOTION_MAX_RESTART_DELAY)
        motionProcess.kill()
      }
    }, MOTION_STALL_TIMEOUT / 3)
    watchdog.unref()

    motionProcess.exited.then(({ code, error }) => {
      clearInterval(watchdog)
      if (error) {
        this.log.error(`FFmpeg motion detection process error: ${error.message}`, cameraConfig.name)
      }
      // A process stopped on purpose is not restarted.
      if (info.process !== motionProcess || (motionProcess.stopping && !stalled)) {
        return
      }
      info.process = undefined
      if (this.shuttingDown) {
        this.motionDetectionProcesses.delete(accessory.UUID)
        return
      }
      if (Date.now() - startTime > MOTION_HEALTHY_RUN) {
        info.restartDelay = MOTION_RESTART_DELAY
      }
      const delay = info.restartDelay
      info.restartDelay = Math.min(info.restartDelay * 2, MOTION_MAX_RESTART_DELAY)
      this.log.warn(`FFmpeg motion detection ${stalled ?? `exited with code ${code}`}${lastMessage ? ` (${lastMessage})` : ''}, restarting in ${delay / 1000} seconds...`, cameraConfig.name)
      info.restartTimeout = setTimeout(() => {
        this.startMotionDetection(accessory, cameraConfig)
      }, delay)
    })
  }

  private stopMotionDetection(uuid: string): void {
    const info = this.motionDetectionProcesses.get(uuid)
    if (info) {
      if (info.restartTimeout) {
        clearTimeout(info.restartTimeout)
      }
      info.process?.stop()
      this.motionDetectionProcesses.delete(uuid)
    }
  }

  /** Has the camera's snapshots, live view and recordings tell the settings page how they go. */
  private reportStatus(delegate: StreamingDelegate, cameraConfig: CameraConfig): void {
    const status = this.status.camera(cameraConfig.name!)
    delegate.snapshots.onAnswer = status.snapshot
    let runs = 0
    const broken = (): void => {
      status.broken()
      if (++runs === BROKEN_RUNS && tcpMayHelp(cameraConfig.videoConfig?.source)) {
        this.log.warn(`The camera's video has arrived with parts missing ${BROKEN_RUNS} times, as when the network loses packets. TCP sends those again: choose it for this camera's stream address on the settings page, or put -rtsp_transport tcp before -i in its source.`, cameraConfig.name)
      }
    }
    delegate.onBrokenVideo = broken
    if (delegate.recordingDelegate) {
      delegate.recordingDelegate.onRecording = status.recording
      delegate.recordingDelegate.onBrokenVideo = broken
    }
  }

  /**
   * Publishes ON to the camera's streaming topic while it sends video to HomeKit, and OFF after.
   */
  publishStreaming(delegate: Pick<StreamingDelegate, 'onStreamingChange'>, cameraConfig: CameraConfig): void {
    const streamTopic = this.config.mqtt ? cameraConfig.mqtt?.streamTopic : undefined
    if (!streamTopic) {
      return
    }
    this.streamingStates.set(streamTopic, 'OFF')
    delegate.onStreamingChange = (streaming: boolean) => {
      const state = streaming ? 'ON' : 'OFF'
      this.streamingStates.set(streamTopic, state)
      this.log.debug(`Publishing ${state} to MQTT topic ${streamTopic}`, cameraConfig.name)
      this.mqttClient?.publish(streamTopic, state, { retain: true })
    }
  }

  /**
   * Connects to the MQTT broker. The MQTT library is loaded only here, so setups without MQTT
   * never load it.
   */
  private async connectMqtt(): Promise<void> {
    const { default: mqtt } = await import('mqtt')
    if (this.shuttingDown) {
      return
    }
    this.log.info('Setting up MQTT connection...')
    const { url, options } = mqttConnection(this.config)
    const client = mqtt.connect(url, options)
    this.mqttClient = client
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
      // Retained, so that a subscriber learns the current state, also after a restart.
      for (const [topic, state] of this.streamingStates) {
        client.publish(topic, state, { retain: true })
      }
      for (const [topic] of this.mqttActions) {
        this.log.debug(`Subscribing to MQTT topic: ${topic}`)
        client.subscribe(topic)
      }
    })
    client.on('message', (topic: string, payload: Buffer) => {
      this.handleMqttMessage(topic, payload.toString())
    })
  }

  /**
   * Sets up the cameras, at once unless one needs FFmpeg's answer about what it can do, asked in
   * the constructor: then once FFmpeg has answered, or after CAPABILITIES_WAIT, without blocking
   * Homebridge meanwhile.
   */
  didFinishLaunching(): void {
    if (this.waitingForFfmpeg.length === 0 && ![...this.cameraConfigs.values()].some(cameraConfig => this.needsFfmpegAnswer(cameraConfig))) {
      this.launch()
      return
    }
    let timer: NodeJS.Timeout | undefined
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CAPABILITIES_WAIT)
    })
    void Promise.race([ffmpegCapabilities(this.config.videoProcessor || ffmpegPathString), waited]).then(() => {
      clearTimeout(timer)
      if (!this.shuttingDown) {
        this.launch()
      }
    })
  }

  private launch(): void {
    for (const { accessory, cameraConfig } of this.waitingForFfmpeg.splice(0)) {
      this.setupAccessory(accessory, cameraConfig)
    }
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

    this.startOnvif()

    if (this.config.mqtt) {
      this.connectMqtt().catch((error: Error) => {
        this.log.error(`MQTT error: ${error.message}`)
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
      this.httpServer = server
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

        // An image posted with a motion or doorbell event becomes the camera's snapshot. Only with a
        // token or on localhost: anyone else on the network could otherwise put pictures in HomeKit.
        if (parsed && request.method === 'POST' && mayCarryImage(request.headers['content-type']) && /^\/?(?:motion|doorbell)\/?$/.test(parsed.path)) {
          if (this.config.tokenhttp || this.config.localhttp) {
            readBody(request).then((body) => {
              const image = postedJpeg(body, request.headers['content-type'])
              const accessory = this.accessories.find(candidate => candidate.displayName === parsed.name)
              const delegate = accessory && this.delegates.get(accessory.UUID)
              if (image && delegate) {
                delegate.useSnapshot(image)
              } else if (!image) {
                this.log.warn('The request carried no JPEG image, so the snapshot comes from the camera.', parsed.name)
              }
              const results = this.httpHandler(parsed.path, parsed.name)
              send(results.error ? 500 : 200, results)
            }, (error: Error) => {
              send(413, { error: true, message: error.message })
            })
            return
          }
          if (!this.warnedAboutPostedImages) {
            this.warnedAboutPostedImages = true
            this.log.warn('Ignoring an image posted to the HTTP server. Set an HTTP token (tokenhttp) or turn on HTTP Localhost Only to use posted images as snapshots.')
          }
        }

        // Read and drop any body, up to a limit.
        let bodyBytes = 0
        request.on('data', (chunk: Buffer) => {
          bodyBytes += chunk.length
          if (bodyBytes > MAX_HTTP_BODY_BYTES) {
            request.destroy()
          }
        })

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

    this.writeRuntimeFacts()
    this.status.start()
  }

  /**
   * Tells the settings page which Homebridge, HAP library and FFmpeg the plugin runs with. The page
   * works without the file, so a storage folder that cannot be written is only worth a debug line.
   * FFmpeg is asked for its version and encoders first; what it does not answer is left out.
   */
  /**
   * Listens to the ONVIF events of each camera that asks for them, and asks each camera linked to
   * ONVIF, in the background, for its snapshot address when it has no stillImageSource and for its
   * details when its settings leave any empty: see OnvifEventSource and OnvifStartupLookup. The
   * ONVIF library is loaded only then: a config without them runs as it did before. A camera that
   * listens to its events hands its details over from that sign-in, and is asked for its snapshot
   * address after its event source signed in, so that it is not signed in to twice at once, and
   * not at all when it refused the password, so that a wrong one is not tried twice.
   */
  private startOnvif(): void {
    const listening = this.accessories.flatMap((accessory) => {
      const cameraConfig = this.cameraConfigs.get(accessory.UUID)
      return cameraConfig && wantsOnvifEvents(cameraConfig) ? [{ accessory, cameraConfig }] : []
    })
    const listens = new Set(listening.map(({ accessory }) => accessory.UUID))
    const looking = this.accessories.flatMap((accessory) => {
      const cameraConfig = this.cameraConfigs.get(accessory.UUID)
      if (!cameraConfig) {
        return []
      }
      const delegate = this.delegates.get(accessory.UUID)
      const snapshot = delegate && wantsOnvifSnapshot(cameraConfig) ? delegate.snapshots.camera : undefined
      const details = wantsOnvifDetails(cameraConfig)
      return snapshot || (details && !listens.has(accessory.UUID)) ? [{ accessory, cameraConfig, snapshot, details }] : []
    })
    if (listening.length === 0 && looking.length === 0) {
      return
    }
    import('./onvif/adapter.js').then(({ onvifClient }) => {
      if (this.shuttingDown) {
        return
      }
      const signIns = new Map<string, OnvifEventSource['signedIn']>()
      const store = listening.length > 0 ? this.provenStore() : undefined
      for (const { accessory, cameraConfig } of listening) {
        const onDevice = wantsOnvifDetails(cameraConfig) ? (device: Parameters<typeof detailsFromOnvif>[0]) => this.heardDetails(accessory, cameraConfig, device) : undefined
        const source = new OnvifEventSource({ camera: cameraConfig, events: this.cameraEvents(accessory), client: onvifClient, store: store!, log: this.log, onDevice, onState: this.status.camera(cameraConfig.name!).events })
        this.eventSources.push(source)
        signIns.set(accessory.UUID, source.signedIn)
        source.start()
      }
      for (const { accessory, cameraConfig, snapshot, details } of looking) {
        const lookup = new OnvifStartupLookup({
          camera: cameraConfig,
          client: onvifClient,
          snapshot,
          ...(details && { onDevice: device => this.heardDetails(accessory, cameraConfig, device) }),
          log: this.log,
          debug: cameraConfig.videoConfig?.debug,
          afterSignIn: signIns.get(accessory.UUID),
        })
        this.snapshotLookups.push(lookup)
        lookup.start()
      }
    }).catch((error: Error) => {
      this.log.error(`Could not load the ONVIF client: ${error.message}`)
    })
  }

  /** Where the plugin keeps which cameras report when motion stops; in memory without a storage folder. */
  private provenStore(): ProvenStore {
    const storagePath = this.api.user?.storagePath?.()
    if (storagePath) {
      return fileProvenStore(storagePath, error => this.log.debug(`Could not write the ONVIF event state: ${error.message}`))
    }
    const proven = new Set<string>()
    return { isProven: name => proven.has(name), setProven: (name, value) => void (value ? proven.add(name) : proven.delete(name)) }
  }

  private writeRuntimeFacts(): void {
    const storagePath = this.api.user?.storagePath?.()
    if (!storagePath) {
      return
    }
    const ffmpegPath = this.config.videoProcessor || ffmpegPathString
    probeFfmpeg(ffmpegPath).then(ffmpeg => writeRuntimeFacts(storagePath, {
      schema: RUNTIME_FACTS_SCHEMA,
      writtenAt: new Date().toISOString(),
      pid: process.pid,
      pluginVersion: version,
      homebridgeVersion: this.api.serverVersion,
      hapVersion: this.api.hap.HAPLibraryVersion?.(),
      nodeVersion: process.versions.node,
      modernCameraSupported: modernHap(this.api.hap) !== undefined,
      ffmpeg: { path: ffmpegPath, ...ffmpeg },
    })).catch((error: Error) => {
      this.log.debug(`Could not write ${runtimeFactsPath(storagePath)}: ${error.message}`)
    })
  }
}
