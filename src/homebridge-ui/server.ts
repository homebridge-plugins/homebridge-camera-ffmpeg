import type { OnvifEvent, PreviewEvent } from './protocol.js'

import process from 'node:process'

import { HomebridgePluginUiServer } from '@homebridge/plugin-ui-utils'

import { probeFfmpeg } from '../ffmpeg/probe.js'
import { killAllFfmpeg } from '../ffmpegRunner.js'
import { onvifClient } from '../onvif/adapter.js'
import { searchNetwork } from '../onvif/discovery.js'
import { ffmpegPathString, getVersion, PLUGIN_NAME } from '../settings.js'
import { CAMERA_STATUS_PATH, FFMPEG_INFO_PATH, MQTT_TEST_PATH, ONVIF_EVENT, ONVIF_PATHS, PREVIEW_EVENT, PREVIEW_PATHS, SNAPSHOT_TEST_PATH, TEST_TONE_PATH, TRIGGER_TEST_PATH } from './protocol.js'
import { cachedAccessories } from './server/cachedAccessories.js'
import { cameraStatusAnswer } from './server/cameraStatus.js'
import { FfmpegInfoService } from './server/ffmpegInfo.js'
import { testMqtt } from './server/mqttTest.js'
import { OnvifService } from './server/onvif.js'
import { OnvifListener } from './server/onvifEvents.js'
import { configuredFfmpeg, PreviewService, quietRepeatedRequests } from './server/preview.js'
import { runtimeAnswer } from './server/runtime.js'
import { SnapshotTester } from './server/snapshot.js'
import { TestToneService } from './server/testTone.js'
import { testTrigger } from './server/triggerTest.js'

/**
 * The settings page's server. The Homebridge UI starts it when the user opens the page and stops
 * it when they close it. What it does is in ./server, as functions that can be tested without it.
 */
class PluginUiServer extends HomebridgePluginUiServer {
  private readonly previews = new PreviewService({
    ffmpegPath: () => configuredFfmpeg(this.homebridgeConfigPath, ffmpegPathString),
    send: event => this.sendPreviewEvent(event),
  })

  private readonly snapshots = new SnapshotTester({
    ffmpegPath: () => configuredFfmpeg(this.homebridgeConfigPath, ffmpegPathString),
    client: onvifClient,
  })

  private readonly tones = new TestToneService({
    ffmpegPath: () => configuredFfmpeg(this.homebridgeConfigPath, ffmpegPathString),
  })

  private readonly ffmpegInfo = new FfmpegInfoService({
    bundled: ffmpegPathString,
    probe: path => probeFfmpeg(path, 5000),
  })

  private readonly onvif = new OnvifService({
    client: onvifClient,
    search: options => searchNetwork(options),
    send: (event: OnvifEvent) => this.pushEvent(ONVIF_EVENT, event),
  })

  private readonly listener = new OnvifListener({
    client: onvifClient,
    send: (event: OnvifEvent) => this.pushEvent(ONVIF_EVENT, event),
    storagePath: () => this.homebridgeStoragePath ?? '',
  })

  constructor() {
    super()
    quietRepeatedRequests()
    this.onRequest('/runtime', () => runtimeAnswer(this.homebridgeStoragePath, getVersion()))
    this.onRequest(CAMERA_STATUS_PATH, () => cameraStatusAnswer(this.homebridgeStoragePath))
    this.onRequest('/cachedAccessories', () => cachedAccessories(this.homebridgeStoragePath, PLUGIN_NAME))
    this.onRequest(PREVIEW_PATHS.start, body => this.previews.start(body))
    this.onRequest(PREVIEW_PATHS.ack, body => this.previews.ack(body))
    this.onRequest(PREVIEW_PATHS.extend, body => this.previews.extend(body))
    this.onRequest(PREVIEW_PATHS.stop, body => this.previews.stop(body))
    this.onRequest(SNAPSHOT_TEST_PATH, body => this.snapshots.test(body))
    this.onRequest(FFMPEG_INFO_PATH, body => this.ffmpegInfo.info(body))
    this.onRequest(MQTT_TEST_PATH, body => testMqtt(body))
    this.onRequest(TRIGGER_TEST_PATH, body => testTrigger(body, { configPath: () => this.homebridgeConfigPath }))
    this.onRequest(TEST_TONE_PATH, body => this.tones.play(body))
    this.onRequest(ONVIF_PATHS.search, body => this.onvif.search(body))
    this.onRequest(ONVIF_PATHS.stopSearch, () => this.onvif.stopSearch())
    this.onRequest(ONVIF_PATHS.check, body => this.onvif.check(body))
    this.onRequest(ONVIF_PATHS.connect, body => this.onvif.connect(body))
    this.onRequest(ONVIF_PATHS.addresses, body => this.onvif.addresses(body))
    this.onRequest(ONVIF_PATHS.listen, body => this.listener.listen(body))
    this.onRequest(ONVIF_PATHS.listenBeat, body => this.listener.beat(body))
    this.onRequest(ONVIF_PATHS.listenSync, body => this.listener.sync(body))
    this.onRequest(ONVIF_PATHS.listenStop, body => this.listener.stop(body))
    this.onRequest(ONVIF_PATHS.motionEnd, body => this.listener.motionEnd(body))
    this.onRequest(ONVIF_PATHS.motionEndReset, body => this.listener.motionEndReset(body))
    // The Homebridge UI sends SIGTERM when the page closes (plugin-ui-utils turns a closed channel
    // into one too). No FFmpeg, a preview's or a snapshot's, may outlive the server: kill them,
    // then exit, which a handler for SIGTERM must now do itself. A camera the live event view
    // listens to gets up to 2 seconds to end its pull point first.
    process.on('SIGTERM', () => {
      this.previews.close()
      this.tones.close()
      this.onvif.close()
      killAllFfmpeg()
      void this.listener.close().finally(() => process.exit(0))
    })
    this.ready()
  }

  /**
   * pushEvent, with the answer it drops: process.send() returns false when the channel to the
   * Homebridge UI is backed up, which is when the preview should send less.
   */
  private sendPreviewEvent(event: PreviewEvent): boolean {
    if (!process.send || !process.connected) {
      return true
    }
    return process.send({ action: 'stream', payload: { event: PREVIEW_EVENT, data: event } })
  }
}

function startPluginUiServer(): PluginUiServer {
  return new PluginUiServer()
}

startPluginUiServer()
