/**
 * Every text the settings page shows, in one place, so the wording can be read as a whole. These
 * are the English texts; `strings.zh-TW.ts` has the same in Traditional Chinese, and
 * `setLanguage()` puts a language's texts in place before the page is drawn. The Homebridge UI
 * shows button labels in capitals.
 */
import type { Speaker } from '../../config/controls.js'
import type { SettingsNoteCode } from '../../config/settingsCheck.js'
import type { CameraAddress, CameraRow } from '../../config/summary.js'
import type { SignInFrom, TalkbackType } from '../../config/talkback.js'
import type { FailureKind, MqttFailureKind, PreviewMode, SnapshotFetchedBy, TestToneFailureKind, TriggerFailureKind } from '../protocol.js'
import type { PlayerName } from './player/players.js'

export const text = {
  cameras: 'Cameras',
  openClassicForm: 'Open the Classic Form',
  closeClassicForm: 'Close the Classic Form',
  classicFormOpen: 'The classic form is open below. This list follows what you change there. Close it before you select SAVE, so that the settings it does not know are kept.',
  listInfo: 'Each camera is its own HomeKit accessory. Add it to the Home app with the setup code shown in the Homebridge log.',
  listInfoBridged: 'Cameras marked On the bridge reach the Home app through the Homebridge bridge, where an older version of the plugin put them. A camera you add now is its own HomeKit accessory: add it to the Home app with the setup code shown in the Homebridge log.',
  dismiss: 'Dismiss',
  loading: 'Reading the config…',
  noCameras: 'No cameras yet',
  noCamerasHint: 'Add your first camera. You can watch its picture before you save.',
  addCamera: 'Add Camera',
  notLoaded: 'The config could not be read from the Homebridge UI.',
  notReadable: 'The config for this plugin is not in a form this page can show. Open the classic form, or the JSON config editor, to look at it.',
  customSource: 'Custom FFmpeg source',
  edited: 'Edited',
  added: 'New',
  bridged: 'On the bridge',
  bridgedHint: 'An older version of the plugin put this camera on the Homebridge bridge, and it works from there as before. To make it an accessory of its own, remove its cached accessory and add the camera to the Home app again. The Home app then treats it as a new camera: its room, automations and recordings start over.',
  notInHomeKit: 'This camera is left out of HomeKit until that is put right.',
  needsAttention: 'Needs attention',
  needsAttentionHint: 'Put this right before saving.',
  /** A camera that works, with settings that need a look: open it to see them. */
  toReview: (settings: number) => `${settings} to review`,
  pluginSettings: 'Plugin Settings',
} as const

const plural = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`

/** The banner that stays while there are changes to save. */
export const unsavedText = {
  title: (cameras: number) => cameras === 0 ? 'You have unsaved changes.' : `You have unsaved changes to ${plural(cameras, 'camera', 'cameras')}.`,
  hint: 'Select SAVE to keep them. Closing keeps a draft.',
  /** While something has to be put right first. */
  hintFix: 'Closing keeps a draft.',
  review: 'Review',
  discardAll: 'Discard All…',
  confirmDiscard: 'Discard all unsaved changes?',
  cancel: 'Cancel',
  discard: 'Discard',
  unnamed: 'A camera without a name',
  edited: (name: string, settings: number) => `${name}: ${plural(settings, 'setting', 'settings')} changed`,
  added: (name: string) => `${name}: new camera`,
  deleted: (name: string) => `${name}: will be deleted`,
  plugin: (settings: number) => `Plugin settings: ${plural(settings, 'setting', 'settings')} changed`,
  pluginSettings: 'Plugin settings',
  settingsProblem: (label: string, problem: string) => `Plugin settings, ${label}: ${problem}`,
  fix: (problems: number) => `Fix ${plural(problems, 'problem', 'problems')} before saving:`,
  problems: {
    sourceMissing: (name: string) => `${name} has no stream address.`,
    videoConfigMissing: (name: string) => `${name} has no video settings.`,
    nameMissing: () => 'A camera has no name.',
    nameDuplicate: (name: string) => `More than one camera is named "${name}".`,
  },
  fieldProblem: (name: string, label: string, problem: string) => `${name}, ${label}: ${problem}`,
  willBeDeleted: (name: string) => `"${name}" will be deleted when you save.`,
  undo: 'Undo',
} as const

/** Why the plugin leaves a camera out of HomeKit, in the few words the list has room for. */
const blockedTexts = {
  videoConfigMissing: 'No video settings',
  sourceMissing: 'No video source',
  nameDuplicate: 'Name used twice',
  other: 'Not set up',
} satisfies Partial<Record<NonNullable<CameraRow['blockedBy']> | 'other', string>>

export function blockedText(code: NonNullable<CameraRow['blockedBy']>): string {
  return (blockedTexts as Partial<Record<string, string>>)[code] ?? blockedTexts.other
}

/**
 * Where a camera's stream comes from. Never holds a user name or a password. Empty for a camera
 * without a source: its state says so.
 */
export function addressText(address: CameraAddress): string {
  switch (address.kind) {
    case 'network':
      return address.host ? `${address.host} · ${address.protocol}` : address.protocol
    case 'device':
      return address.input
    case 'custom':
      return text.customSource
    default:
      return ''
  }
}

/** The offer of a draft kept from an earlier visit. */
export const offerText = {
  title: (time: string) => `You have unsaved changes from ${time}.`,
  hint: 'They were kept when the page closed without saving.',
  restore: 'Restore',
  discard: 'Discard',
} as const

/** The Camera tab. */
export const cameraTabText = {
  name: 'Name',
  nameMissing: 'Enter a name. The Home app shows it.',
  nameDuplicate: 'Another camera has this name. HomeKit tells cameras apart by their names.',
  renamed: 'Renaming gives the camera a new identity in HomeKit. It will appear as a new accessory and has to be added to the Home app again.',
  streamAddress: 'Stream address',
  streamAddressHint: 'Where the camera\'s video comes from.',
  setUpFrom: (model: string) => `Set up from: ${model}`,
  sourceMissing: 'Enter the camera\'s stream address.',
  smallStream: 'This camera also has a smaller stream',
  smallStreamHint: 'Used for video motion analysis and the snapshots of the Homebridge UI\'s camera tiles. It needs far less CPU than the main stream.',
  smallStreamAddress: 'Small stream address',
  smallStreamPath: 'Enter the smaller stream\'s path to use it.',
  homeApp: 'Shown in the Home app',
  homeAppHint: 'Empty fields show what the camera reports through ONVIF, read again each time Homebridge starts, or else the plugin\'s default. A value typed here stays.',
  extraOptions: 'Extra input options',
  extraOptionsHint: 'Change them on the Advanced tab.',
  manufacturer: 'Manufacturer',
  model: 'Model',
  serialNumber: 'Serial number',
  firmwareRevision: 'Firmware version',
} as const

/** How the camera is doing, on the Camera tab. */
export const statusText = {
  title: 'Status',
  fine: 'No problems',
  look: 'Needs a look',
  since: (time: string) => `Since Homebridge started: ${time}.`,
  snapshotFrom: {
    address: 'From the camera\'s own picture address.',
    still: 'From the FFmpeg input under Snapshots.',
    posted: 'A picture sent to the plugin.',
    running: 'From video that is running anyway, which costs the camera nothing more.',
    feed: 'From the snapshot feed.',
    video: 'From the video, with a connection to the camera for each one.',
  },
  snapshotFailing: (time: string) => `The Home app has had none since ${time}.`,
  noSnapshot: 'The Home app has not asked for one yet.',
  motion: 'Motion',
  doorbell: 'Doorbell',
  last: (time: string) => `Last: ${time}.`,
  never: 'None yet.',
  eventsLabel: 'Camera events',
  events: {
    'connecting': () => 'Connecting to the camera.',
    'listening': (time: string) => `Listening since ${time}.`,
    'lost': (time: string) => `Connection lost: ${time}. The plugin keeps trying.`,
    'no-events': () => 'The camera offers no events.',
    'stopped': () => 'Stopped.',
  },
  losses: (count: number) => count === 1 ? 'Lost once.' : `Lost ${count} times.`,
  recorded: (count: number, time: string) => count === 1 ? `1 recording: ${time}.` : `${count} recordings, the last: ${time}.`,
  empty: (count: number, time: string) => count === 1 ? `1 stayed empty: ${time}.` : `${count} stayed empty, the last: ${time}.`,
  broken: (count: number, time: string) => `Arrived with parts missing in ${count} recordings or live views, the last: ${time}.`,
  tcpHint: 'The stream comes over UDP, which does not send lost packets again. TCP does.',
  brokenHint: 'The network loses packets, or the camera sends broken video. Check its Wi-Fi signal or its cable.',
  useTcp: 'Use TCP',
} as const

/** The ONVIF panel of the Camera tab, and what a linked camera fills in on other tabs. */
export const onvifPanelText = {
  linked: 'Linked to ONVIF',
  notLinked: 'ONVIF',
  notLinkedHint: 'Link this camera to ONVIF to read its stream addresses and details from the camera.',
  link: 'Link to ONVIF\u2026',
  linkGo: 'Link',
  linking: 'Linking\u2026',
  cancel: 'Cancel',
  address: 'ONVIF address',
  addressMissing: 'Enter the address, or select Unlink to remove the link.',
  addressWrong: 'Enter an address that begins with http:// or https://.',
  addressHint: 'The camera\'s device service, such as http://192.168.1.21/onvif/device_service.',
  username: 'ONVIF username',
  password: 'ONVIF password',
  mainProfile: 'Main stream profile',
  smallProfile: 'Small stream profile',
  none: 'None',
  profilesHint: 'Refresh from the camera to choose among its profiles.',
  refresh: 'Refresh from Camera',
  reading: 'Reading from the camera\u2026',
  matches: 'Everything here matches what the camera says.',
  differences: 'The camera says otherwise:',
  apply: 'Apply Changes',
  keep: 'Keep As It Is',
  unlink: 'Unlink',
  unlinkConfirm: 'Unlink this camera from ONVIF? Its stream addresses stay as they are. The plugin no longer follows the camera\'s own motion detection and doorbell, and takes no snapshots that need the ONVIF address or sign-in.',
  passwordOffer: 'Also update the password in this camera\'s stream addresses?',
  passwordUpdate: 'Update Them',
  useCameraDetails: 'Use the Camera\'s Details',
  followsCamera: 'The fields the camera reports are now empty: the Home app shows what the camera reports, read again each time Homebridge starts.',
  fromCamera: '(from the camera)',
  useCameraAddress: 'Use the Camera\'s Address',
  noSnapshot: 'The camera has no snapshot address. Still pictures come from the video stream.',
  unusableSnapshot: 'The camera gives a snapshot address the plugin cannot read as being on the camera\'s host, so it is not used. Still pictures come from the video stream.',
  useSmallStream: 'Use the Camera\'s Small Stream',
  noSmallStream: 'The camera offers no smaller stream.',
  snapshotSignIn: 'The address is written without the user name and password: the plugin signs in with the camera\'s ONVIF ones when the camera asks. This needs plugin version 4.5.0 or later.',
  changed: (label: string) => `${label}:`,
  empty: '(empty)',
  fields: {
    source: 'Stream address',
    subSource: 'Small stream address',
    stillImageSource: 'Picture address',
    manufacturer: 'Manufacturer',
    model: 'Model',
    serialNumber: 'Serial number',
    firmwareRevision: 'Firmware version',
  } as Record<string, string>,
} as const

/** The Video tab. */
export const videoTabText = {
  modernNote: 'This camera is Modern: HomeKit gets the tiers on the Recording tab, the camera\'s H.265 passed through. The settings here apply only if it stays Standard.',
  how: 'How video reaches HomeKit',
  copy: 'Pass the camera\'s video through (lightest)',
  copyHint: 'Uses almost no CPU. The camera has to send H.264.',
  recommended: 'Recommended for this camera',
  copyHevc: 'This camera sends H.265, which HomeKit live view cannot play.',
  software: 'Convert in Homebridge (works with any camera)',
  softwareHint: 'Works with any camera. Uses the most CPU.',
  hardware: 'Convert with the graphics chip',
  hardwareHint: 'Uses the graphics chip of the machine running Homebridge.',
  hardwareEncoder: 'Graphics chip encoder',
  noHardware: 'The FFmpeg Homebridge runs has no graphics chip encoder for H.264.',
  notFound: (name: string) => `${name} (not found in this FFmpeg)`,
  gpuDevice: 'Add the graphics chip to the stream address',
  gpuDeviceHint: (options: string) => `Adds ${options} in front of the input.`,
  customEncoder: (name: string) => `Custom encoder: ${name}`,
  customHint: 'Set by FFmpeg options on the Advanced tab.',
  limitsOff: 'Passing the video through sends it as the camera makes it.',
  size: 'Largest picture',
  asked: 'Whatever HomeKit asks for',
  sameAsCamera: 'Same as the camera',
  custom: 'Custom\u2026',
  width: 'Width',
  height: 'Height',
  fps: 'Highest frame rate',
  fpsValue: (fps: number) => `${fps} fps`,
  bitrate: 'Highest bitrate',
  kbits: 'kbit/s',
  noLimit: 'No limit',
  forceMax: 'Always use these limits',
  forceMaxHint: 'HomeKit normally asks for less on small screens and slow connections. Turn on to ignore that.',
  maxStreams: 'Viewers at the same time',
  turn: 'Turn the picture',
  turns: {
    none: 'As it is',
    mirror: 'Mirror',
    flip: 'Flip upside down',
    rotate180: 'Rotate 180\u00B0',
    rotateRight: 'Rotate 90\u00B0 right',
    rotateLeft: 'Rotate 90\u00B0 left',
  } as Record<string, string>,
  turnNotLive: 'Live view is not turned while the camera\'s video is passed through. Snapshots and recordings are.',
  convertInstead: 'Convert in Homebridge',
  customFilters: 'Custom filters',
  more: 'More video options',
  encoderOptions: 'Encoder options',
  encoderOptionsPlaceholder: '-preset ultrafast -tune zerolatency',
  mapvideo: 'Video track',
  mapvideoAll: 'The first video track',
  mapvideoTrack: (line: { file: number, stream: number, codec: string, width?: number, height?: number }) =>
    `${line.file}:${line.stream} \u00B7 ${line.codec}${line.width ? ` \u00B7 ${line.width} \u00D7 ${line.height}` : ''}`,
  packetSize: 'Packet size',
  packetSizeProblem: 'Use a multiple of 188, such as 1316.',
  wholeNumber: (min: number) => `Enter a whole number from ${min} up.`,
} as const

/** The Sound & Microphone tab. */
export const soundTabText = {
  fromCamera: 'From the camera',
  audio: 'Send the camera\'s sound to HomeKit',
  testSound: 'Test Sound',
  testSoundHint: 'Starts the preview and shows the sound level.',
  hasSound: (description: string) => `This camera's stream has sound: ${description}.`,
  noSound: 'This camera\'s stream has no sound.',
  unknownSound: 'Test Sound shows whether the stream has sound.',
  codecs: { aac: 'AAC', opus: 'Opus', pcm_mulaw: 'G.711 \u00B5-law', pcm_alaw: 'G.711 A-law', mp3: 'MP3', adpcm_g726: 'G.726' } as Record<string, string>,
  kiloHertz: (rate: number) => `${rate / 1000} kHz`,
  channels: (count: number) => count === 1 ? 'mono' : count === 2 ? 'stereo' : `${count} channels`,
  format: 'Sound format',
  formats: { aac: 'AAC-ELD (default)', opus: 'Opus' },
  noAacEld: 'The FFmpeg Homebridge runs has no AAC-ELD encoder (libfdk_aac). Choose Opus.',
  unknownFormat: (name: string) => `The settings name the sound format "${name}", which the plugin does not know: it sends AAC-ELD.`,
  track: 'Sound track',
  trackFirst: 'The first sound track',
  trackLine: (line: { file: number, stream: number, codec: string }) => `${line.file}:${line.stream} \u00B7 ${line.codec}`,
  toCamera: 'To the camera',
  talkback: 'Talk back through the camera\'s speaker',
  experimental: 'Experimental',
  speaker: 'Speaker output',
  speakerHint: 'FFmpeg output options that send audio to the camera. This differs by brand.',
  speakerMissing: 'Enter FFmpeg output options, or turn talking back off.',
  speakerType: 'Camera speaker',
  speakerTypeHint: 'The plugin talks to the speaker of these cameras itself. Other sends the sound with FFmpeg output options.',
  speakerTypes: {
    'onvif': 'ONVIF camera',
    'tplink': 'TP-Link',
    'tplink-streamd': 'TP-Link, older firmware (port 8800)',
    'hikvision': 'Hikvision',
    'other': 'Other (FFmpeg output)',
  } satisfies Record<Speaker, string>,
  speakerChoose: 'Choose a camera speaker',
  speakerUnknown: (type: string) => `The talkback setting names a camera speaker this page does not know ("${type}"), so talking back is off. Choose one above.`,
  talksTo: (address: string, signIn: SignInFrom, channel?: number, https?: boolean) => `Talks to ${address}${channel === undefined ? '' : `, two-way audio channel ${channel}`}${https ? ', over HTTPS' : ''}, ${({
    source: 'with the stream address\'s sign-in',
    onvif: 'with the ONVIF sign-in',
    override: 'with the sign-in set below',
    none: 'without a sign-in',
  })[signIn]}.`,
  speakerNoHost: 'The stream address names no camera to talk to. Enter the speaker host under "Use another address or sign-in".',
  speakerNotRtsp: 'ONVIF talking back goes over the stream address, which must start with rtsp://.',
  overrides: 'Use another address or sign-in',
  overridesHint: 'For a stream that comes through a recorder or a relay. An empty field takes what the stream address says.',
  overridesInUse: 'In use',
  overridesNotInUse: 'Not in use',
  speakerHost: 'Speaker host',
  speakerPort: 'Speaker port',
  speakerUsername: 'Speaker user name',
  speakerPassword: 'Speaker password',
  speakerChannel: 'Two-way audio channel',
  speakerHttps: 'Over HTTPS',
  portProblem: 'Enter a port from 1 to 65535, or leave it empty.',
  channelProblem: 'Enter a channel from 1 to 999, or leave it empty.',
  fromScript: (brand: string) => `This speaker output sends to a ${brand} camera through a script. The plugin now talks to it itself, with no script.`,
  useBuiltIn: (label: string) => `Use "${label}" instead`,
  testTone: 'Play Test Tone',
  testToneHint: 'A voice says "Mic check, 1, 2, 3" through the speaker output above, saved or not, and "Testing, testing, 1, 2, 3" the next time.',
  testToneSpeakerHint: 'A voice says "Mic check, 1, 2, 3" through the camera\'s speaker, as set above, saved or not, and "Testing, testing, 1, 2, 3" the next time.',
  tonePlaying: 'Playing…',
  toneSent: 'Sent. You should hear a voice from the camera.',
  toneFailed: {
    'no-target': () => 'Enter the speaker output first.',
    'busy': () => 'A tone is still playing. Try again in a moment.',
    'no-ffmpeg': (message?: string) => `FFmpeg could not be started${message ? ` (${message})` : ''}. Check the FFmpeg in Plugin Settings.`,
    'failed': (message?: string) => message ? `FFmpeg could not send the tone: ${message}` : 'FFmpeg could not send the tone.',
    'timeout': (message?: string, speaker?: TalkbackType) => speaker
      ? `The camera at ${message} did not answer in time. Check its address, and that it is on.`
      : 'FFmpeg did not finish sending the tone. Check the address and port in the speaker output.',
    'unreachable': (message?: string) => `Nothing answered at ${message}. Check the camera's address, and that it is on.`,
    'auth': () => 'The camera refused the user name or password. Set the speaker\'s sign-in under "Use another address or sign-in".',
    'unsupported': (_message?: string, speaker?: TalkbackType) => ({
      'onvif': 'The camera has no ONVIF audio backchannel, or none in G.711. Choose another camera speaker, or Other.',
      'tplink': 'The camera did not take talking back this way. Older TP-Link firmware takes "TP-Link, older firmware (port 8800)".',
      'tplink-streamd': 'The camera did not take talking back on port 8800. Newer TP-Link firmware takes "TP-Link".',
      'hikvision': 'The camera refused two-way audio on this channel, or does not use G.711. Check the channel, and that two-way audio is on in the camera\'s own settings.',
    })[speaker ?? 'onvif'],
    'no-speaker': (message?: string) => message === 'not-rtsp'
      ? 'ONVIF talking back goes over the stream address, which must start with rtsp://.'
      : 'The stream address names no camera to talk to. Enter the speaker\'s host under "Use another address or sign-in".',
  } satisfies Record<TestToneFailureKind, (message?: string, speaker?: TalkbackType) => string>,
  template: 'Start from a template',
  templates: { rtpMulaw: 'RTP, G.711 \u00B5-law', rtpAlaw: 'RTP, G.711 A-law', mobotix: 'Mobotix RTP pager' } as Record<string, string>,
  recordings: 'HomeKit Secure Video clips include sound when the switch above is on and "Record Audio" is on for this camera in the Home app.',
} as const

/** The Motion & Doorbell tab. */
export const motionTabText = {
  motion: 'Motion sensor',
  doorbell: 'Doorbell',
  triggers: 'What triggers them',
  triggersNeedSensor: 'Nothing here has an effect until the motion sensor or the doorbell above is on.',
  on: 'On',
  off: 'Off',
  /** In place of On, for a trigger that has no sensor to turn on. */
  needsSensor: 'Needs a sensor',
  mqtt: 'MQTT message',
  noBroker: 'No MQTT broker is set for the plugin. Set one in the plugin\'s settings first.',
  mqttGroups: { motion: 'Motion', reset: 'Motion ends', doorbell: 'Doorbell' } as Record<string, string>,
  topic: 'Topic',
  message: 'Message',
  pattern: 'Pattern (RE2)',
  mqttHint: 'A pattern, when set, is used instead of the message. With neither, the message is the camera\'s name.',
  mqttLabel: (group: string, field: string) => `${group}: ${field}`,
  streamTopic: 'Tell MQTT while the camera is streaming',
  streamTopicHint: 'The plugin sends ON to this topic while HomeKit watches or records the camera, and OFF after.',
  http: 'HTTP request',
  httpOff: 'The plugin\'s HTTP server is off. Set its port in the plugin\'s settings to trigger motion with a URL.',
  httpHint: 'Calling these URLs triggers motion and rings the doorbell.',
  httpToken: 'The URLs include the plugin\'s HTTP token.',
  copyUrl: (what: string) => `Copy the ${what} URL`,
  analysis: 'Video analysis in Homebridge',
  analysisSwitch: 'Look for motion in the picture',
  analysisHint: 'FFmpeg compares pictures of the camera\'s smaller stream. It runs all the time, so it uses CPU even when nobody watches.',
  analysisNeedsSmall: 'Needs the camera\'s smaller stream. Turn it on on the Camera tab first.',
  analysisNeedsMotion: 'Needs the motion sensor above.',
  sensitivity: 'Sensitivity',
  sensitivityHint: 'How much of the picture has to change, from 0.01 (most sensitive) to 0.1. 0.03 by default.',
  sensitivityProblem: 'Enter a number from 0.01 to 0.1.',
  switches: 'Switches in the Home app',
  switchesSwitch: 'Add switches for motion and the doorbell',
  switchesHint: 'Lets automations and people trigger motion and the doorbell by hand.',
  clearAfter: 'Clear motion after',
  clearAfterHint: 'Applies to MQTT, HTTP, switches and video analysis. Video analysis also waits this long before it reports motion again, or 15 seconds while this is empty. Never is for MQTT and HTTP only: with it, switches and video analysis clear motion after 1 second.',
  seconds: 'seconds',
  never: 'Never',
  timeoutProblem: 'Enter a whole number of seconds from 1 up.',
  motionDoorbell: 'Also ring the doorbell on motion',
  motionDoorbellHint: 'Makes motion alerts show on Apple TV.',
  motionDoorbellNeedsDoorbell: 'Needs the doorbell above.',
  more: 'More',
} as const

/** The camera's own detection on the Motion & Doorbell tab, and the live event view (S18). */
export const onvifEventsText = {
  title: 'The camera\'s own detection (ONVIF)',
  needsSetup: 'Needs setup',
  needsLink: 'Link this camera to ONVIF on the Camera tab to use its own motion detection.',
  useIt: 'Use the camera\'s own detection',
  useItHint: 'The camera tells the plugin about motion and presses of its doorbell button through ONVIF events.',
  needsSensor: 'Turn on the motion sensor or the doorbell above, or choose the events for them below.',
  motionTrigger: 'Motion trigger',
  doorbellTrigger: 'Doorbell trigger',
  usual: 'The camera\'s usual events',
  noEvent: 'No event',
  chooseEvents: 'Choose Events\u2026',
  chooseHint: 'See what the camera sends, and tick the events that count.',
  motionEnds: 'Motion ends',
  ends: {
    auto: 'Automatically',
    camera: 'When the camera says it has stopped',
    timer: 'A set time after the last motion event',
  } as Record<string, string>,
  endsHint: {
    auto: (seconds: number) => `${seconds} seconds after the last motion event, until the camera shows that it reports when motion stops; from then on, when it says so.`,
    camera: () => 'When the camera sends its stop event. After an hour without one, motion ends anyway.',
    timer: (seconds: number) => `${seconds} seconds after the last motion event. The camera\'s stop events are ignored.`,
  } as Record<string, (seconds: number) => string>,
  hold: 'Seconds after the last motion event',
  holdProblem: 'Enter a whole number of seconds from 1 up.',
  join: 'Seconds after the camera\'s stop event',
  joinHint: 'Joins motions close together into one recording, as many cameras stop and start again while someone walks past. 0 ends motion at once.',
  joinProblem: 'Enter a whole number of seconds from 0 up.',
  proven: 'The plugin found that this camera reports when motion stops, so motion ends when the camera says so.',
  notProven: 'The plugin has not seen this camera report when motion stops yet.',
  reset: 'Reset',
  resetHint: 'The plugin starts over at the next motion.',
  resetDone: 'Reset. The plugin starts over at the next motion.',
  resetFailed: 'Could not reset it.',
  clearAfterNote: 'Motion from the camera\'s own detection ends as set above, not with Clear motion after.',
  // The live event view.
  eventsFrom: (name: string) => `Events from ${name}`,
  intro: 'Tick what each event should do. To find the right one, walk in front of the camera or press its doorbell button: the event that arrives lights up.',
  state: {
    connecting: 'Connecting',
    listening: 'Listening',
    lost: 'Reconnecting',
    stopped: 'Stopped',
  } as Record<string, string>,
  pause: 'Pause',
  resume: 'Resume',
  clear: 'Clear',
  done: 'Done',
  listenAgain: 'Listen Again',
  filters: { all: 'All', motion: 'Motion', doorbell: 'Doorbell', other: 'Other' } as Record<string, string>,
  filterLabel: 'Show',
  hideRepeats: 'Hide repeats',
  askStates: 'Ask for Current States',
  askStatesRefused: 'This camera does not support it.',
  eventList: 'Events',
  motion: 'Motion',
  doorbell: 'Doorbell',
  tick: (use: string, name: string) => `${use}: ${name}`,
  byHand: 'Written by hand in the config in a form the page cannot change.',
  lastSeen: (time: string) => `Last seen ${time}`,
  notSeen: 'Not seen yet',
  on: 'On',
  off: 'Off',
  showMore: (count: number) => `Show ${count} more ${count === 1 ? 'event' : 'events'} this camera can send`,
  showFewer: 'Show fewer events',
  // What counts now, under the list.
  summary: 'What counts now',
  sensorOff: { motion: 'The motion sensor is off. Tick Motion on an event to turn it on.', doorbell: 'The doorbell is off. Tick Doorbell on an event to turn it on.' },
  turnedOn: { motion: 'The motion sensor was off. It is now on.', doorbell: 'The doorbell was off. It is now on.' },
  automatic: 'Automatic',
  usualWhenSeen: 'The camera\'s usual events, once it sends one.',
  noneCounts: { motion: 'No event. The camera\'s events never report motion.', doorbell: 'No event. The camera\'s events never ring the doorbell.' },
  useUsualLabel: (use: string) => `Use the usual events for ${use}`,
  everyEvent: 'every event',
  isTrue: (item: string) => `${item} = true`,
  useUsual: 'Use the Usual Events',
  log: (count: number) => count === 0 ? 'Event log' : `Event log (${count})`,
  logEmpty: 'Nothing yet.',
  columns: { time: 'Time', event: 'Event', source: 'Source', data: 'Data', would: 'Would trigger' },
  initialized: 'State',
  repeated: (count: number) => `\u00D7${count}`,
  would: {
    motionOn: 'Motion on',
    motionOnFor: (seconds: number) => `Motion on for ${seconds} s`,
    motionOff: (seconds: number) => seconds > 0 ? `Motion off after ${seconds} s, unless it starts again` : 'Motion off',
    motionGoesOn: 'Motion goes on (another event started it too)',
    timerEnds: 'Ignored (the timer ends motion)',
    repeatedState: 'Ignored (a repeated state)',
    doorbell: 'Doorbell rings',
    none: '\u2014',
  },
  connecting: 'Connecting to the camera\'s event service\u2026',
  waiting: 'Listening\u2026 Nothing yet. Walk in front of the camera.',
  quiet: 'Still nothing after 30 seconds. Check that motion detection is turned on in the camera\'s own settings.',
  pausedCount: (count: number) => `Paused. ${count} ${count === 1 ? 'event' : 'events'} arrived while paused.`,
  limit: 'Stopped listening after 5 minutes.',
  stoppedListening: 'Stopped listening.',
  interrupted: 'Stopped listening because the connection to Homebridge was interrupted.',
  noEvents: 'This camera does not offer ONVIF events.',
  refusedSubscription: 'The camera refused another event subscription. It may allow only a few at a time. Wait a minute and try again, or restart the camera.',
  auth: 'The camera rejected the ONVIF user name or password.',
  lost: 'Lost the connection to the camera. Reconnecting\u2026',
  clock: (offset: string) => `The camera\'s clock is ${offset} off. Sign-in was adjusted for it.`,
  confirm: 'This camera allows one event listener at a time. Listening here may interrupt the plugin\'s own events for about a minute.',
  listenAnyway: 'Listen Anyway',
  cancel: 'Cancel',
  stopsSeen: (times: Array<number>) => `This camera reports when motion stops (seen ${times.length} ${times.length === 1 ? 'time' : 'times'}, ${times.map(time => `${time} s`).join(times.length === 2 ? ' and ' : ', ')} after it started).`,
  useStops: 'Use the Camera\'s Stop Events',
  usingStops: 'Motion ends when the camera says it has stopped.',
  // Under the event they are about.
  digitalInputHint: 'Often a doorbell button wired to the camera.',
  statusHint: 'How the camera is doing, not something it saw. Some cameras send it every minute, so leave it unticked.',
  statusCounts: (names: string) => `${names} says how the camera is doing, not that something happened in front of it, and may come every minute.`,
  statusTakeOut: 'Stop Counting It',
  peopleHint: 'To count only people as motion, tick Motion here and untick it on the others.',
  topicNames: {
    'VideoSource/MotionAlarm': 'Motion alarm',
    'RuleEngine/CellMotionDetector/Motion': 'Cell motion detection',
    'RuleEngine/MotionRegionDetector/Motion': 'Motion region detection',
    'Device/Trigger/MotionDetector': 'Motion detector',
    'RuleEngine/MyRuleDetector/Visitor': 'Doorbell pressed',
    'RuleEngine/MyRuleDetector/PeopleDetect': 'Person detected',
    'RuleEngine/MyRuleDetector/VehicleDetect': 'Vehicle detected',
    'RuleEngine/MyRuleDetector/DogCatDetect': 'Pet detected',
    'RuleEngine/MyRuleDetector/FaceDetect': 'Face detected',
    'RuleEngine/MyRuleDetector/Package': 'Package detected',
    'RuleEngine/PeopleDetector/People': 'Person detected',
    'RuleEngine/FieldDetector/ObjectsInside': 'Object inside area',
    'RuleEngine/LineDetector/Crossed': 'Line crossed',
    'RuleEngine/ObjectDetection/Object': 'Object detected',
    'RuleEngine/TamperDetector/Tamper': 'Tamper detection',
    'Device/Trigger/DigitalInput': 'Digital input',
    'VideoSource/GlobalSceneChange': 'Scene change',
    'VideoSource/ImageTooDark': 'Image too dark',
    'VideoSource/ImageTooBright': 'Image too bright',
    'VideoSource/ImageTooBlurry': 'Image too blurry',
    'Monitoring/ProcessorUsage': 'Processor load',
    'Monitoring/OperatingTime': 'Operating time',
    'Device/HardwareFailure': 'Hardware fault',
  } as Record<string, string>,
} as const

/** The Recording (HomeKit Secure Video) tab. */
export const recordingTabText = {
  recording: 'Record with HomeKit Secure Video',
  needs: 'What recording needs',
  sensor: 'Motion sensor or doorbell is on',
  sensorMissing: 'Turn on the motion sensor or the doorbell on the Motion & Doorbell tab.',
  trigger: 'It has a trigger',
  triggerMissing: 'Choose what triggers motion on the Motion & Doorbell tab.',
  hub: 'A home hub (Apple TV or HomePod)',
  icloud: 'An iCloud+ plan',
  met: 'Done',
  notMet: 'Missing',
  outside: 'Set up outside Homebridge',
  prebuffer: 'Start clips a few seconds before the event',
  prebufferHint: 'Keeps reading the camera while recording is on in the Home app. One extra FFmpeg process per camera.',
  recordingCopy: 'Record the camera\'s own video',
  recordingCopyHint: 'Saves most of the CPU a recording takes, as nothing is converted. Needs H.264 no larger than 1920x1080, with a keyframe at least every 4 seconds. Otherwise clips are converted, and the log says why.',
  recordingCopyFilter: 'Off while this camera has a video filter: clips are converted, so that the filter applies to them.',
  afterSaving: 'After saving, turn recording on for this camera in the Home app.',
} as const

/** HomeKit's newer camera form, for iOS 27, at the end of the Recording tab. */
export const modernFormText = {
  title: 'HomeKit camera type',
  standard: 'Standard',
  standardHint: 'Works with every Apple device.',
  modern: 'Modern (HomeKit Secure Video 3)',
  modernHint: 'Higher quality video. Every Apple device in your home, including the home hub, must be on version 27 or later.',
  badge: 'Modern',
  badgeHint: 'In HomeKit\'s newer camera form, for iOS 27.',
  needsHevc: (codec: string) => `HomeKit's iOS 27 camera form needs H.265. This camera sends ${codec}, and converting it would load this computer, so it stays Standard.`,
  notOffered: 'This camera is set to Modern, HomeKit\'s newer camera form. Its settings show here once the running plugin says that this Homebridge has the form: Homebridge 2.6 or later, restarted since the plugin was updated.',
  needs: 'What Modern needs',
  met: 'Done',
  notMet: 'Missing',
  unknown: 'Not checked',
  hap: 'Homebridge with HAP-NodeJS 2.4.0 or later',
  hapRunning: (hap: string) => `This Homebridge has HAP-NodeJS ${hap}.`,
  node: 'Node.js 22.20 or later',
  nodeRunning: (version: string) => `This Homebridge runs Node.js ${version}.`,
  nodeOld: (version: string) => `This Homebridge runs Node.js ${version}. Update Node.js to 22.20 or later.`,
  hevc: 'The camera sends H.265',
  startPreview: 'Start a preview to check.',
  hevcMissing: 'The streams checked are not H.265. Modern passes the camera\'s own H.265 through and converts nothing.',
  opus: 'Opus audio',
  opusHint: 'Modern sends the camera\'s sound as Opus, whatever the Sound format is.',
  opusMissing: 'The FFmpeg in use has no Opus encoder (libopus). Choose one that has it in Plugin Settings.',
  noSound: 'No sound is sent: sound is off on the Sound tab.',
  devices: 'Every Apple device and home hub is on iOS 27, tvOS 27 or later',
  devicesHint: 'Homebridge cannot see this. Check it yourself.',
  trigger: 'A motion sensor or doorbell is set up',
  triggerMissing: 'Turn on the motion sensor or the doorbell on the Motion & Doorbell tab: Modern starts its recordings at their events.',
  videoFilter: 'Live view and recordings need no video filter',
  videoFilterMissing: (filters: string) => `Modern passes the camera's video through as it is, so the video filters (${filters}) apply to snapshots only: what they crop, mask or turn is seen as the camera sends it in live view and in recordings.`,
  videoFilterNowhere: (filters: string) => `Modern passes the camera's video through as it is, and snapshots leave out video filters that need the graphics chip, so the video filters (${filters}) apply nowhere: what they crop, mask or turn is seen as the camera sends it in live view, in recordings and in snapshots.`,
  streams: 'The camera\'s streams',
  streamNames: { source: 'Main stream', subSource: 'Small stream' },
  notChecked: 'Not checked yet',
  streamRow: (stream: string, found: string) => `${stream}: ${found}`,
  check: 'Check',
  checkStream: { source: 'Check the main stream', subSource: 'Check the small stream' },
  notUsed: 'Not used: Modern takes H.265 only.',
  sizeUnknown: 'The preview has not found its size. Check it again, or write its tier in the classic form.',
  fpsUnknown: 'The preview has not found a frame rate of 60 or less. Check it again, or write its tier in the classic form.',
  bitrateUnknown: 'Bitrate not measured yet. Check this stream: the preview measures it while it shows the stream as it is.',
  kbits: (kbps: number) => `${kbps} kbit/s`,
  tiers: 'What HomeKit gets',
  uses: { view: 'Live view', record: 'Recording', both: 'Live view and recording' },
  useChecked: 'Use the Checked Streams',
  useCheckedHint: 'Writes the tiers again from the streams checked above, as they were found.',
  tierLeftOut: (place: number) => `Tier ${place} in the config is left out as it is written. Use the checked streams to write the tiers again.`,
  refusals: {
    tiersMissing: 'The camera stays Standard until it has a tier: check its streams above.',
    needsHevc: 'The camera stays Standard: its tiers are all H.264, and converting it would load this computer.',
    noUsableTier: 'The camera stays Standard: none of its tiers can be used. Use the checked streams to write them again.',
    noTrigger: 'The camera stays Standard until its motion sensor or doorbell is on.',
  },
  aboveApple: (stream: string, kbps: number, maximum: number, size: string) => `${stream}: ${kbps} kbit/s is above Apple's ${maximum} kbit/s for ${size}. Lower this stream's bitrate in the camera to ${maximum} kbit/s or less, then check it again: a stream far above what HomeKit is told can start rough.`,
  watchAway: (stream: string, kbps: number) => `${stream}: ${kbps} kbit/s. An Apple Watch away from home plays this camera only when its lowest tier is 225 kbit/s or less: to allow it, lower this stream's bitrate in the camera.`,
  speakerNone: 'In Modern, the camera has a speaker in HomeKit only with talking back set up on the Sound tab.',
  speakerRate: 'In Modern, a viewer\'s voice reaches the speaker output as Opus at 48 kHz: give the output its own rate with -ar, such as -ar 8000 or -ar 16000.',
  afterSaving: 'Takes effect after you save and restart Homebridge.',
  confirmModern: (name: string) => `Switch ${name} to Modern?`,
  hidesRecordings: 'The Home app hides this camera\'s recordings while it is Modern. They come back when you switch it back to Standard.',
  everyDevice: 'Every Apple device and home hub in your home must be on iOS 27, tvOS 27 or later. Devices on older versions cannot use this camera.',
  staysPaired: 'The camera stays paired, and keeps its room and automations.',
  filtersSnapshotsOnly: (filters: string) => `The video filters (${filters}) apply to snapshots only: live view and recordings show the camera's video as it sends it, with nothing cropped or masked.`,
  filtersNowhere: (filters: string) => `The video filters (${filters}) apply nowhere, as they need the graphics chip: live view, recordings and snapshots show the camera's video as it sends it, with nothing cropped or masked.`,
  switchToModern: 'Switch to Modern',
  needsTier: 'Check the camera\'s streams first: Modern needs an H.265 stream whose size, frame rate and bitrate the preview has found.',
  confirmStandard: (name: string) => `Switch ${name} back to Standard?`,
  hidesModernRecordings: 'The Home app hides the recordings made while the camera was Modern, and shows the earlier ones again.',
  switchToStandard: 'Switch to Standard',
  cancel: 'Cancel',
} as const

/** The Snapshots tab. */
export const snapshotsTabText = {
  where: 'Where still pictures come from',
  frame: 'A frame from the video stream',
  frameHint: 'Works with any camera. Takes a moment, as FFmpeg has to open the stream.',
  address: 'A picture address on the camera (fastest)',
  addressHint: 'Many cameras give a JPEG at an address of their own.',
  addressLabel: 'Picture address',
  addressPlaceholder: 'http://192.168.1.20/snapshot.jpg',
  addressMissing: 'Enter the picture\'s address, such as http://192.168.1.20/snapshot.jpg.',
  addressWrong: 'Enter an address that starts with http:// or https://, without spaces.',
  custom: 'Custom FFmpeg input',
  customHint: 'FFmpeg options that open the picture, such as -i rtsp://\u2026',
  customLabel: 'FFmpeg input for still pictures',
  customMissing: 'Enter FFmpeg input options, such as -i http://192.168.1.20/snapshot.cgi.',
  posted: 'Events sent over HTTP can carry their own picture, which is shown for 30 seconds.',
  fromAddress: 'Snapshots come from the camera\'s own picture address, which the plugin downloads itself, without FFmpeg, signing in as the camera asks. While it fails, snapshots come from the video.',
  fromAddressOwnSignIn: 'It signs in with the user name and password in the address.',
  fromAddressOnvifSignIn: 'It signs in with the camera\'s ONVIF user name and password, as the address is on the camera\'s ONVIF host and holds none of its own.',
  fromOnvif: 'When the camera gives a picture address through ONVIF, snapshots come from there: the plugin asks for the address at start-up and signs in to it with the camera\'s ONVIF user name and password. When it gives none, and until a picture came from it, they come from the video.',
  fromVideo: 'Snapshots come from a frame of the video: the newest keyframe of the recording buffer while it runs, or else a frame FFmpeg takes from the stream.',
  fromCustom: 'Snapshots come from this FFmpeg input, which FFmpeg opens for every snapshot.',
  fromCustomAddress: 'Snapshots come from this address, which the plugin downloads itself first, without FFmpeg, as a picture address on the camera. When the camera gives the plugin no picture there, such as a video stream, FFmpeg fetches it as written from then on. While it fails, snapshots come from the video.',
  useOnvif: 'Use the picture address the camera gives through ONVIF',
  useOnvifHint: 'Turn this off for a camera whose picture there is wrong, such as old or too small: snapshots then come from the video.',
} as const

/** The Advanced tab. */
export const advancedTabText = {
  debug: 'Log FFmpeg output for this camera',
  debugHint: 'Writes FFmpeg\'s own messages to the Homebridge log. Turn it off again once the camera works.',
  debugReturn: 'Log FFmpeg output for talk-back',
  options: 'FFmpeg options',
  optionsHint: 'The settings of the other tabs, as the plugin hands them to FFmpeg. A change here shows there, and the other way round.',
  fields: {
    source: 'Video source',
    subSource: 'Small stream source',
    stillImageSource: 'Still image source',
    videoFilter: 'Video filters',
    encoderOptions: 'Encoder options',
    vcodec: 'Video encoder',
    mapvideo: 'Video track',
    mapaudio: 'Sound track',
    returnAudioTarget: 'Speaker output',
  } as Record<string, string>,
  sourceNotGuided: 'The Camera tab shows the stream address as FFmpeg options because of this.',
  filtersCustom: '"Turn the picture" on the Video tab shows "Custom filters" because of this.',
  encoderCustom: '"How video reaches HomeKit" on the Video tab shows "Custom encoder" because of this.',
  unknown: 'Other settings kept as they are',
  unknownHint: 'This camera has settings this page does not show. They are saved unchanged.',
} as const

/** Adding a camera. */
export const addText = {
  title: 'Add a Camera',
  manualTitle: 'Enter the address yourself',
  manualHint: 'For anything FFmpeg can read: RTSP, HTTP, a USB camera, a file.',
  enterManually: 'Enter Manually',
  cancel: 'Cancel',
  otherWays: 'Other ways to add',
  streamAddress: 'Stream address',
  name: 'Name',
  namePlaceholder: 'Front Door',
  previewHint: 'Enter the stream address to watch the camera before you add it.',
  add: 'Add Camera',
  nameMissing: 'Enter a name. The Home app shows it.',
  nameDuplicate: 'Another camera has this name. HomeKit tells cameras apart by their names.',
  sourceMissing: 'Enter the camera\'s stream address.',
  fixFirst: 'Put the marked fields right to add the camera.',
} as const

/** Days, hours and minutes, as a time is written in a sentence. */
/** Finding a camera's model in the catalogue (S04, S05), and adding it from its template (S06). */
export const modelText = {
  findTitle: 'Find your camera\'s model',
  searchLabel: 'Search by brand or model',
  searchPlaceholder: 'Search by brand or model, e.g. Reolink RLC-810A',
  loading: 'Loading the list of cameras\u2026',
  loadFailed: 'The list of cameras did not load. Search your network, or enter the address yourself.',
  /** The same, when the page may be past the time its files are served. */
  loadFailedLong: 'The list of cameras did not load, because this page has been open for more than 30 minutes. Close the settings and open them again, or enter the address yourself.',
  brands: 'Brands',
  columns: { model: 'Model', stream: 'Stream', source: 'Source' },
  anyModel: '(any model)',
  known: (model: string) => `Found in the list of camera models: ${model}.`,
  results: (count: number) => count === 1 ? '1 camera found' : `${count} cameras found`,
  noMatch: (query: string) => `No camera matches \u201C${query}\u201D.`,
  didYouMean: 'Did you mean',
  usePattern: (brand: string) => `Don't see your model? Use the ${brand} pattern`,
  enterYourself: 'Enter the address yourself',
  trust: {
    community: (year?: number) => year ? `Shared by a user \u00B7 ${year}` : 'Shared by a user',
    generic: 'Brand pattern',
    verified: (version: string) => `Checked by maintainers \u00B7 ${version}`,
  },
  about: {
    community: (year?: number) => year ? `Shared by a user in ${year}.` : 'Shared by a user.',
    generic: 'The address most of this brand\'s cameras use.',
    verified: (version: string) => `Checked by the maintainers on a real camera with version ${version}.`,
  },
  stream: {
    sound: 'Sound',
    mainAndSmall: 'main and small stream',
    device: 'Device on this computer',
    fromCamera: 'Address from the camera',
  },
  backToSearch: 'Back to search',
  host: 'IP address or host name',
  username: 'Username',
  password: 'Password',
  channel: 'Channel',
  port: 'Port',
  streamId: 'Stream ID',
  streamChoice: 'Stream',
  main: 'Main (best quality)',
  small: 'Small',
  result: 'Stream address this makes',
  notes: 'Notes from the person who shared it',
  left: (names: string) => `This shared configuration used settings that are no longer needed (${names}). They are left out; the preview will suggest what suits your computer.`,
  hostMissing: 'Enter the camera\'s IP address or host name.',
  hostWrong: 'Enter only the IP address or host name, such as 192.168.1.20 or camera.local.',
  channelWrong: 'Enter the channel as a number, such as 1.',
  portWrong: 'Enter a port from 1 to 65535.',
  streamIdMissing: 'Enter the stream ID, without spaces or slashes.',
  noFixedAddress: 'This camera reports its own stream address. Sign in with ONVIF to read it.',
  continueOnvif: 'Continue with ONVIF',
  alsoOnvif: 'This camera also answers ONVIF, which reads its addresses for you.',
  useOnvif: 'Use ONVIF instead',
  pastedAddress: 'Stream address',
  motion: 'Motion sensor',
  motionHint: 'Something has to report the motion: MQTT, HTTP, a switch, or FFmpeg watching the picture. Set it up on the Motion & Doorbell tab once the camera is added.',
  tryVariant: (more: number) => `Try another address pattern (${more} more)`,
  tryPattern: (brand: string) => `Try the ${brand} pattern instead`,
  variant: (number: number, of: number) => `Address pattern ${number} of ${of}`,
} as const

/**
 * What to know about a brand, and where to find the address of a camera with no fixed one, by
 * the keys the catalogue gives (catalog/brands).
 */
export const catalogText = {
  hints: {
    recorderChannel: 'On a recorder, the channel is the camera\'s number there. A camera on its own uses 1.',
    reolinkChannel: 'Reolink numbers channels from 01. On a recorder, use the camera\'s channel there.',
    tapoAccount: 'Use the camera account set up in the Tapo app under Advanced Settings, not your TP-Link ID.',
    doorbirdUser: 'Use a DoorBird user that may watch live video, as set in the DoorBird app.',
    foscamPort: 'Many Foscam cameras take video and snapshots on port 88. If the preview does not start, check the camera\'s port settings.',
    eufyRtsp: 'Turn on RTSP for the camera in the eufy Security app first.',
    wyzeFirmware: 'Wyze cameras stream over RTSP only with Wyze\'s RTSP firmware, where you also choose the user name and password.',
  } as Record<string, string>,
  howTo: {
    unifiProtect: 'In UniFi Protect, open the camera\'s settings, turn on an RTSP stream under Advanced, and copy its address. Paste it below, without the ?enableSrtp at its end.',
    synology: 'In Surveillance Station, open IP Camera, right-click the camera and choose to share its stream path. Paste the RTSP address below.',
    onvif: 'This camera\'s stream address depends on its settings. Sign in with ONVIF to read it.',
  } as Record<string, string>,
}

const clockTexts = {
  days: (days: number) => `${days} d`,
  hours: (hours: number) => `${hours} h`,
  minutes: (minutes: number) => `${minutes} min`,
}

/** How far a camera's clock is off, as in "2 h 13 min". */
export function clockOffText(offsetMs: number): string {
  const minutes = Math.round(Math.abs(offsetMs) / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  return [
    days > 0 && clockTexts.days(days),
    hours > 0 && clockTexts.hours(hours),
    (rest > 0 || minutes === 0) && clockTexts.minutes(rest),
  ].filter(Boolean).join(' ')
}

/** Adding a camera found through ONVIF: find it, sign in, choose its streams, check and name it. */
export const onvifAddText = {
  routeTitle: 'Search your network',
  routeHint: 'Finds cameras on your network and reads their stream addresses for you.',
  routeButton: 'Search with ONVIF',
  steps: ['Find', 'Sign in', 'Streams', 'Check & name'],
  stepsLabel: 'Steps',
  searching: 'Searching your network\u2026',
  stop: 'Stop',
  searchAgain: 'Search Again',
  foundCount: (count: number) => count === 1 ? '1 camera answered.' : `${count} cameras answered.`,
  stopped: 'Search stopped.',
  alreadyAdded: 'Already added',
  unnamed: 'ONVIF camera',
  noneTitle: 'No cameras answered.',
  noneReasons: ['ONVIF may be turned off in the camera\'s settings.', 'The camera may be on another network or VLAN.'],
  docker: 'Homebridge is running in Docker. Network search may need host networking. You can enter the camera\'s address below instead.',
  notListed: 'Camera not listed?',
  host: 'IP address or host name',
  hostPlaceholder: '192.168.1.50',
  port: 'Port',
  portPlaceholder: '80',
  portRange: 'Enter a port from 1 to 65535, or leave it empty.',
  hostWrong: 'Enter the camera\'s IP address or host name only, such as 192.168.1.50.',
  checkAddress: 'Check This Address',
  checking: 'Checking\u2026',
  noServer: 'The plugin\'s helper process is not running, so previews and ONVIF are unavailable. Editing still works.',
  username: 'Username',
  usernamePlaceholder: 'admin',
  password: 'Password',
  accountHint: 'Use an account created for ONVIF if your camera has separate ONVIF users.',
  progress: {
    'reached': ['Reaching the camera', 'Reached the camera'],
    'signed-in': ['Signing in', 'Signed in'],
    'details': ['Reading the camera\'s details', 'Read the camera\'s details'],
    'streams': ['Reading its streams', 'Read its streams'],
  } as Record<string, [doing: string, done: string]>,
  clock: (off: string) => `The camera's clock is ${off} off. Sign-in was adjusted for it; recordings on the camera itself may show the wrong time.`,
  rejected: 'The camera rejected this user name or password.',
  noAnswer: (at: string) => `The camera did not answer at ${at}.`,
  notOnvif: 'This address answered, but not as an ONVIF device.',
  noVideo: 'This device has no video service. It may be an I/O module.',
  unusableStream: 'The camera gives a stream address the plugin cannot read as being on the camera\'s host, so it is not used. Choose another profile, or add the camera by its address.',
  back: 'Back',
  continue: 'Continue',
  mainTitle: 'Main stream (live view and recording)',
  smallTitle: 'Small stream (motion analysis and quick checks)',
  none: 'None',
  oneStream: 'This camera offers one stream.',
  noSound: 'No sound',
  h265Note: 'HomeKit needs H.264. Homebridge will convert it, which uses more CPU. Choose an H.264 stream if the camera has one.',
  onlyH265: 'This camera offers H.265 only. HomeKit needs H.264, so Homebridge converts the video, which takes a lot of CPU; a graphics chip can do it, on the Video tab.',
  useSnapshot: 'Use the camera\'s snapshot address',
  readingAddresses: 'Reading the stream addresses\u2026',
  givenHost: (given: string, used: string) => `The camera gave its address as ${given}, which may not be reachable from Homebridge, so ${used} is used, where it answered.`,
  noSnapshot: 'The camera has no snapshot address, so still pictures come from the video stream.',
  name: 'Name',
  sound: 'Send the camera\'s sound to HomeKit',
  motion: 'Motion sensor, from the camera\'s own detection',
  doorbell: 'Doorbell',
  copy: 'Pass the camera\'s video through',
  copyHint: 'Recommended for this camera: it sends H.264, so Homebridge does not have to convert its live view.',
  recording: 'Record with HomeKit Secure Video',
  recordingHint: 'Needs a home hub and an iCloud+ plan.',
  recordingNeedsTrigger: 'Turn on the motion sensor or the doorbell to record.',
  previewH265: 'This camera sends H.265. The preview shows What HomeKit gets: the video after Homebridge converts it.',
} as const

/** A profile's video, as in "H.264 · 1920 × 1080 · 25 fps · 4096 kbit/s". */
export function profileVideoText(video: { codec: string, width?: number, height?: number, fps?: number, kbps?: number }): string {
  const codec: Record<string, string> = { H264: 'H.264', H265: 'H.265', HEVC: 'H.265', JPEG: 'MJPEG', MPEG4: 'MPEG-4' }
  return [
    codec[video.codec] ?? video.codec,
    video.width && video.height ? `${video.width} \u00D7 ${video.height}` : undefined,
    video.fps ? `${video.fps} fps` : undefined,
    video.kbps ? `${video.kbps} kbit/s` : undefined,
  ].filter(Boolean).join(' \u00B7 ')
}

/** A profile's sound, as in "AAC · 16 kHz". */
export function profileSoundText(audio: { codec: string, sampleRate?: number } | undefined): string {
  if (!audio) {
    return onvifAddText.noSound
  }
  const codec: Record<string, string> = { 'AAC': 'AAC', 'MP4A-LATM': 'AAC', 'MPEG4-GENERIC': 'AAC', 'G711': 'G.711', 'PCMU': 'G.711 \u00B5-law', 'PCMA': 'G.711 A-law', 'G726': 'G.726' }
  return [codec[audio.codec] ?? audio.codec, audio.sampleRate ? `${audio.sampleRate / 1000} kHz` : undefined].filter(Boolean).join(' \u00B7 ')
}

/** A stream address, given as fields, as a URL or as FFmpeg options. */
export const streamText = {
  modeLabel: 'How the address is given',
  modes: { guided: 'Guided', paste: 'Paste a URL', raw: 'FFmpeg options' },
  protocol: 'Protocol',
  host: 'Host',
  port: 'Port',
  path: 'Path',
  username: 'Username',
  password: 'Password',
  connectOver: 'Connect over',
  transports: { tcp: 'TCP (recommended)', udp: 'UDP', http: 'HTTP tunnel', auto: 'Let FFmpeg choose' } as Record<string, string>,
  otherTransport: (value: string) => `${value} (as written)`,
  hostMissing: 'Enter the camera\'s address, such as 192.168.1.20.',
  noSpaces: (what: string) => `${what} cannot have spaces.`,
  portRange: 'Enter a port from 1 to 65535, or leave it empty.',
  notHeld: 'An address cannot hold this as it is. Write / ? # and spaces as %2F %3F %23 %20.',
  passwordWarning: 'This password has characters that may need encoding in a stream address. Check it with the preview.',
  rawPlaceholder: '-rtsp_transport tcp -i rtsp://\u2026',
  pastePlaceholder: 'rtsp://user:password@192.168.1.22:554/stream1',
  pasteLabel: 'Stream URL',
  pasteNotRead: 'This is not an address the page can show as fields. Use FFmpeg options for it.',
  keptAs: (reason: string) => `This camera's stream is set with FFmpeg options that cannot be shown as fields (${reason}). It works as before and is saved unchanged.`,
  keptReasons: {
    notText: 'it is not text',
    severalInputs: 'it has more than one input',
    inputWithoutValue: 'nothing follows -i',
    unknownOption: (option: string) => `it uses ${option}, which this page does not know`,
    hostNotUnderstood: 'the address after -i cannot be read',
    notExact: 'fields would not write it back exactly as it is',
    device: 'it reads a device, not a network address',
  },
  startOver: 'Start over with guided setup',
  confirmStartOver: 'Start over with guided setup?',
  confirmStartOverHint: 'The FFmpeg options stay until the new address is complete. Cancel or REVERT brings them back.',
  cancel: 'Cancel',
  rawLabel: 'FFmpeg options',
  keptNoInput: 'This camera\'s FFmpeg options name no input: there is no -i in them. FFmpeg then has nothing to open, so the camera is unlikely to work. They are saved unchanged.',
  noInput: 'FFmpeg options name the input after -i, such as -i rtsp://192.168.1.20/stream.',
  result: 'What FFmpeg will be given',
  partLabel: (address: string, part: string) => `${address}: ${part}`,
} as const

/** Words the editor's fields share. */
export const fieldText = {
  show: 'Show',
  hide: 'Hide',
} as const

export type TabId = 'camera' | 'video' | 'sound' | 'motion' | 'recording' | 'snapshots' | 'advanced'

export const editorText = {
  allCameras: 'All Cameras',
  cameras: 'Cameras',
  add: 'Add',
  revert: 'Revert',
  confirmRevert: (name: string) => `Put "${name}" back the way it was when you opened this page?`,
  cancel: 'Cancel',
  tabsLabel: 'Settings for this camera',
  tabs: {
    camera: 'Camera',
    video: 'Video',
    sound: 'Sound',
    motion: 'Motion & Doorbell',
    recording: 'Recording',
    snapshots: 'Snapshots',
    advanced: 'Advanced',
  } satisfies Record<TabId, string>,
  /** The full names of the tabs whose label is a short form. */
  tabTitles: {
    sound: 'Sound & Microphone',
    recording: 'Recording (HomeKit Secure Video)',
  } as Partial<Record<TabId, string>>,
  /** A button to the tab, or to Plugin Settings, where a setting that is missing is made. */
  openTab: (tab: string) => `Open the ${tab} Tab`,
  openSettings: 'Open Plugin Settings',
  hasErrors: 'has errors',
  delete: 'Delete\u2026',
  confirmDelete: (name: string) => `Delete "${name}"?`,
  deleteHint: 'It is removed from the configuration when you select SAVE. Also remove it from the Home app, where it will show as not responding.',
  deleteNewHint: 'It was added on this visit and has not been saved yet.',
  deleteCamera: 'Delete Camera',
  hevc: 'HomeKit cannot play this camera\'s H.265 video as it is. Choose "Convert in Homebridge" or switch the camera to H.264.',
  configChanges: (count: number) => `Config changes (${count})`,
  copyJson: 'Copy JSON',
  includesPasswords: 'Includes passwords.',
  copied: 'Copied.',
  copyFailed: 'The browser did not let the page copy it.',
  changeMarks: { added: 'added', removed: 'removed', changed: 'changed' },
} as const

/** What in a camera's settings needs a look (config/settingsCheck.ts): the line under its name, and the list it opens. */
export const checkText = {
  count: (settings: number) => settings === 1 ? '1 setting here needs a look.' : `${settings} settings here need a look.`,
  review: 'Review',
  notes: {
    nameMissing: name => `This camera has no name. The plugin calls it "${name}".`,
    sourceWithoutInput: () => 'The FFmpeg options of the video name no input (-i), so FFmpeg has nothing to open.',
    stillImageWithoutInput: () => 'The FFmpeg input for still pictures names no input (-i), so FFmpeg has nothing to take them from.',
    videoFilterWithCopy: () => 'The camera\'s video is passed through, so video filters, such as turning the picture, do not reach live view. They apply to snapshots, and to recordings that Homebridge converts.',
    acodecUnsupported: name => `The plugin does not know the sound format "${name}", and sends AAC-ELD.`,
    recordingWithoutTrigger: () => 'Recording is on, but the motion sensor and the doorbell are off. HomeKit records only when one of them is triggered.',
    prebufferWithoutRecording: () => '"Start clips a few seconds before the event" does nothing while recording is off.',
    recordingCopyWithoutRecording: () => '"Record the camera\'s own video" does nothing while recording is off.',
    recordingCopyWithFilter: () => '"Record the camera\'s own video" does nothing with this camera\'s video filter: clips are converted, so that the filter applies to them.',
    onvifNotObject: () => 'The onvif setting is not a group of settings, so the plugin does not use ONVIF for this camera.',
    onvifAddressInvalid: () => 'The ONVIF address is not one the plugin can use, such as http://192.168.1.21/onvif/device_service, so it does not use ONVIF for this camera.',
    onvifEventsWithoutTrigger: () => 'The camera\'s own detection is on, but the motion sensor and the doorbell are off, so its events do nothing.',
    onvifMotionEndUnknown: value => `The plugin does not know "${value}" as a way for motion to end, and chooses one itself.`,
    onvifMotionHoldInvalid: value => `The time after which ONVIF motion ends, "${value}", is not a number of seconds above 0, so it is 30 seconds.`,
    onvifMotionJoinInvalid: value => `The wait after the camera\'s stop event, "${value}", is not a number of seconds, so it is 10 seconds.`,
    onvifTopicsInvalid: key => `${key} is not a list of events, so the plugin uses the camera's usual events.`,
    talkbackIgnored: () => 'Talking back is set twice. The plugin uses the FFmpeg output (returnAudioTarget), not the camera speaker (talkback).',
    talkbackTypeUnknown: type => `The plugin does not know the camera speaker "${type}", so talking back is off.`,
    talkbackUnusable: problem => problem === 'not-rtsp'
      ? 'Talking back is off: over ONVIF it needs a stream address that starts with rtsp://.'
      : problem === 'not-object' ? 'Talking back is off: the talkback setting is not a group of settings.' : 'Talking back is off: the settings name no camera to talk to.',
    stillRepeatsSource: () => 'Still pictures are set to come from the video\'s own address. Without that setting the plugin takes them from there too, and can also use the newest picture of a recording buffer that runs, or the picture address the camera gives through ONVIF.',
    limitsWithCopy: () => 'The camera\'s video is passed through, so the limits for its size, frame rate and bitrate do nothing.',
    forceMaxWithoutLimit: () => '"Always use these limits" is on, but no limit is set, so it does nothing.',
    analysisWithEvents: () => 'Video analysis and the camera\'s own detection are both on. Video analysis keeps an FFmpeg running all the time, and the camera\'s own events cost far less. If they are enough, turn video analysis off.',
    firmwareFixed: version => `The firmware version is written here as ${version}, so the Home app keeps showing that after the camera is updated.`,
  } satisfies Record<SettingsNoteCode, (detail: string) => string> as Record<SettingsNoteCode, (detail: string) => string>,
  /** The button that takes the setting out, for the notes that have one. */
  changes: {
    acodecUnsupported: 'Remove the Sound Format',
    prebufferWithoutRecording: 'Turn It Off',
    recordingCopyWithoutRecording: 'Turn It Off',
    recordingCopyWithFilter: 'Turn It Off',
    stillRepeatsSource: 'Remove the Setting',
    limitsWithCopy: 'Remove the Limits',
    forceMaxWithoutLimit: 'Turn It Off',
    firmwareFixed: 'Use What the Camera Reports',
  } as Partial<Record<SettingsNoteCode, string>>,
} as const

/** Plugin Settings (S23): the settings of the plugin as a whole. */
export const settingsText = {
  title: 'Plugin Settings',
  http: 'Events over HTTP',
  httpSwitch: 'Let other devices trigger motion and the doorbell over HTTP',
  httpHint: 'Each camera\'s URLs are on its Motion & Doorbell tab.',
  port: 'Port',
  portProblem: 'Enter a port from 1 to 65535.',
  localOnly: 'Only from this computer',
  localOnlyHint: 'For other plugins and scripts on this computer.',
  token: 'Token',
  tokenHint: 'Requests must carry it. Leave it empty to accept them without one.',
  generate: 'Generate',
  open: 'Anyone on your network can trigger motion and the doorbell. Set a token or allow only this computer.',
  mqtt: 'MQTT',
  broker: 'Broker address',
  brokerHint: 'Leave it empty to turn MQTT off. Each camera\'s topics are on its Motion & Doorbell tab.',
  mqttPort: 'Port',
  tls: 'Use TLS',
  username: 'Username',
  password: 'Password',
  /** The fields' names where their section does not show, as in the list of problems. */
  labels: {
    httpPort: 'HTTP port',
    token: 'HTTP token',
    broker: 'MQTT broker address',
    mqttPort: 'MQTT port',
    username: 'MQTT username',
    password: 'MQTT password',
    ffmpegPath: 'FFmpeg path',
    name: 'Plugin name',
  },
  testConnection: 'Test Connection',
  testConnectionHint: 'Connects once with the settings above, saved or not.',
  mqttTesting: (host: string) => `Connecting to ${host}…`,
  mqttResult: {
    'ok': (host: string) => `Connected to ${host}.`,
    'no-broker': () => 'Enter the broker\'s address first.',
    'no-username': () => 'Enter a username too: MQTT sends a password only with one.',
    'refused': (host: string) => `Nothing answered at ${host}. Check the address and port, and that the broker is running.`,
    'not-found': (host: string) => `No computer answers to the name in ${host}. Check the address.`,
    'timeout': (host: string) => `${host} did not answer in time. Check the address, the port and any firewall between.`,
    'unreachable': (host: string) => `This computer has no way to reach ${host}.`,
    'auth': (host: string) => `The broker at ${host} turned down the username or password.`,
    'tls': (host: string, detail?: string) => `TLS failed with ${host}${detail ? ` (${detail})` : ''}. Check that this port takes TLS, or turn TLS off.`,
    'closed': (host: string) => `${host} hung up before it answered. If the broker wants TLS, turn on Use TLS.`,
    'other': (host: string, detail?: string) => `Could not connect to ${host}${detail ? `: ${detail}` : '.'}`,
  } satisfies Record<'ok' | MqttFailureKind, (host: string, detail?: string) => string>,
  noServer: 'The settings page\'s server did not answer. Try again in a moment.',
  ffmpeg: 'FFmpeg',
  otherFfmpeg: 'Use a different FFmpeg',
  otherFfmpegHint: 'The plugin comes with its own FFmpeg. Turn this on to use another one, such as a build with your graphics chip\'s encoder.',
  ffmpegPath: 'Path',
  ffmpegPathHint: 'Such as /usr/local/bin/ffmpeg. Homebridge must be able to run it.',
  ffmpegPathProblem: 'Enter the path to FFmpeg, or turn this off.',
  ffmpegChecking: 'Asking FFmpeg for its version…',
  ffmpegVersion: (version: string) => `FFmpeg ${version}`,
  ffmpegNoVersion: 'FFmpeg',
  ffmpegMissing: (path: string) => `Nothing answered as FFmpeg at ${path}.`,
  ffmpegUnknown: 'The settings page\'s server could not be asked which FFmpeg this is.',
  hasEncoder: ', available',
  lacksEncoder: ', missing',
  encoderNames: { libfdk_aac: 'AAC-ELD', libopus: 'Opus', h264_videotoolbox: 'VideoToolbox', h264_vaapi: 'VAAPI', h264_qsv: 'Quick Sync', h264_v4l2m2m: 'V4L2', h264_omx: 'OMX', hevc_videotoolbox: 'VideoToolbox', hevc_vaapi: 'VAAPI', hevc_qsv: 'Quick Sync', libx265: 'libx265' } as Record<string, string>,
  hevc: 'H.265',
  hevcEncoders: (names: string) => `H.265 (${names})`,
  bridge: 'Bridge',
  childBridge: 'Runs on its own child bridge',
  mainBridge: 'Runs on the main bridge',
  // The names the Homebridge UI gives them.
  childBridgeHint: 'To change it, select Child Bridge Config in the plugin\'s menu on the Plugins page of the Homebridge UI.',
  childBridgeUnnamed: 'It has no name, so Homebridge gives it the plugin\'s package name, and the log warns at each start that the Home app may not take it.',
  nameChildBridge: (name: string) => `Name it ${name}`,
  mainBridgeHint: 'To give it a child bridge, select Set Up Child Bridge by the plugin on the Plugins page of the Homebridge UI.',
  more: 'More',
  name: 'Name',
  nameHint: 'The plugin\'s name in the Homebridge log.',
  help: 'Help',
  pluginName: 'Homebridge Camera FFmpeg',
  version: (version: string) => `Version ${version}`,
  openClassicForm: 'Open the Classic Form',
  closeClassicForm: 'Close the Classic Form',
  classicFormOpen: 'The classic form is open below. This page follows what you change there.',
  classicFormHint: 'The Homebridge UI makes this form. While it is open, it fills in defaults and drops the settings it does not know. Close it before you select SAVE: the page then puts those back and keeps your changes.',
} as const

/** The preview panel's words. */
/** Test Snapshot, beside the preview. */
export const snapshotText = {
  test: 'Test Snapshot',
  running: 'Taking a snapshot…',
  picture: 'The snapshot',
  failed: 'No snapshot.',
  took: (ms: number) => ms < 100 ? `Took ${ms} ms` : `Took ${(ms / 1000).toFixed(1)} s`,
  size: (width: number, height: number) => `${width} \u00D7 ${height}`,
  bytes: (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`,
  how: (how: SnapshotFetchedBy, host?: string) => {
    switch (how) {
      case 'address':
        return host ? `fetched directly from ${host}` : 'fetched directly'
      case 'onvif':
        return host ? `fetched directly from ${host}, the address the camera gives through ONVIF` : 'fetched directly from the address the camera gives through ONVIF'
      case 'ffmpeg':
        return host ? `fetched by FFmpeg from ${host}` : 'fetched by FFmpeg'
      case 'stream':
        return 'a frame from the video stream'
    }
  },
  signedIn: (scheme: 'basic' | 'digest') => `signed in with ${scheme === 'digest' ? 'Digest' : 'Basic'}`,
  handedOver: 'Not the camera\'s own snapshot, so FFmpeg fetched it, as the plugin then does:',
  fellBack: 'A frame of the video, as the plugin takes while the camera\'s picture address cannot be used:',
}

export const previewText = {
  /** The button that shows them on a phone. */
  options: 'Preview options and test snapshot',
  start: 'Start Preview',
  startHint: 'Opens one connection to the camera for up to 60 seconds.',
  loading: 'Loading the video decoder…',
  connecting: 'Connecting to the camera…',
  seconds: (seconds: number) => `${seconds} s`,
  stillTrying: 'Still trying. Some cameras take a while to send the first picture.',
  cancel: 'Cancel',
  stop: 'Stop',
  live: 'Live',
  extend: '+60 s',
  extendLabel: 'Play 60 seconds longer',
  timeLeft: 'Time left',
  keyframesOnly: 'This browser cannot decode every picture in time, so the preview shows keyframes only.',
  soundOn: 'Turn sound on',
  soundOff: 'Turn sound off',
  soundLevel: 'Sound level',
  soundFailed: 'The sound could not be played.',
  decibels: (db: number) => `${db < 0 ? '\u2212' : ''}${Math.abs(Math.round(db))} dB`,
  settingsChanged: 'Settings changed.',
  restart: 'Restart Preview',
  startAgain: 'Start Again',
  tryAgain: 'Try Again',
  showOutput: 'Show FFmpeg Output',
  hideOutput: 'Hide FFmpeg Output',
  copy: 'Copy',
  copied: 'Copied.',
  copyFailed: 'Select the text and copy it.',
  simulate: 'Simulate',
  mode: 'Preview',
  modes: {
    homekit: 'What HomeKit gets',
    camera: 'Camera stream only',
  },
  modeHints: {
    homekit: 'Runs the same FFmpeg command as a live view in the Home app.',
    camera: 'Shows the camera\'s own stream, passed through, with nothing converted.',
    passedThrough: 'This camera is Modern: HomeKit gets its H.265 as it is, so this shows the camera\'s own stream, with nothing converted.',
  },
  stream: 'Stream',
  streams: {
    source: 'Main stream',
    subSource: 'Small stream',
  },
  simulations: {
    phone: 'iPhone or iPad · 1920 × 1080',
    away: 'Away from home · 1280 × 720',
    small: 'Small view · 640 × 360',
    watch: 'Apple Watch · 320 × 240',
  },
  stats: {
    input: 'Input',
    inputSound: 'Input sound',
    output: 'Output',
    encoder: 'Encoder',
    firstPicture: 'First picture',
    dropped: 'Dropped',
    player: 'Player',
  },
  realTime: (speed: string) => `${speed} real time`,
  frames: (count: number) => `${count} ${count === 1 ? 'frame' : 'frames'}`,
  leftOut: (count: number) => `${count} left out to keep up`,
  /** Pictures the browser's media element did not show. */
  notShown: (count: number) => `${count} not shown by the browser`,
  /** How long a picture takes from its arrival to the screen. */
  delay: (ms: number) => `${ms} ms delay`,
  uncompressed: 'Uncompressed',
  none: 'None',
  passedThrough: 'Passed through',
  passedThroughValue: 'passed through',
  slowEncoder: (speed: string) => `This computer cannot convert the video fast enough (${speed}). Choose a smaller picture or pass the video through.`,
  players: {
    hardware: 'Hardware decoder',
    builtin: 'Built-in player',
    browser: 'Browser decoder',
    compat: 'Compatibility view',
  },
  playerHints: {
    hardware: 'The browser\'s own video decoder.',
    builtin: 'The browser\'s own video player, used where the Homebridge UI allows it.',
    browser: 'A video decoder that runs in this page. Browsers lend a page their own decoder only over HTTPS.',
    compat: 'Pictures made by Homebridge, about ten a second. Used only when this browser cannot play the video itself.',
  },
  /** Why the Compatibility view plays, above the picture. */
  compat: {
    h265: 'No decoder for the camera\'s H.265 video could be loaded, so you are seeing a compatibility view (10 pictures a second).',
    load: 'The browser decoder could not be loaded, so you are seeing a compatibility view (10 pictures a second).',
    slow: 'This device cannot decode the video fast enough, so you are seeing a compatibility view (10 pictures a second).',
    /** After the first two, when the page may be past the time its files are served. */
    openLong: 'This page has been open for more than 30 minutes: close the settings and open them again to load it.',
    realEncoder: 'The statistics are from the real encoder.',
    why: 'Why?',
    whyText: 'Compatibility view is only used when no decoder for the camera\'s video can be loaded in this browser, for H.264 or H.265, or when this device is too slow to decode.',
  },
  ended: {
    limit: (seconds: number) => `Preview stopped after ${seconds < 120 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`}.`,
    stopped: 'Preview stopped.',
    hidden: 'Preview stopped while the page was in the background.',
    lost: 'Preview stopped because the connection to Homebridge was interrupted.',
    heartbeat: 'Preview stopped because the page stopped answering.',
    replaced: 'Preview stopped because another one started.',
    finished: 'The stream ended.',
  },
} as const

/** Why a preview failed, and what to do about it, by the kind of failure. */
const failureTexts = {
  rtspTcp: 'If the camera\'s address is RTSP, try -rtsp_transport tcp before -i.',
  auth: { title: 'The camera rejected the user name or password.', hint: 'Check the user name and password in the camera\'s address.' },
  unreachable: {
    title: (host?: string) => host ? `Could not reach the camera at ${host}.` : 'Could not reach the camera.',
    hint: 'Check the address and that the camera is on.',
  },
  notFound: { title: 'The camera does not have a stream at this path.', hint: 'Check the path in the camera\'s address.' },
  busy: { title: 'The camera refused another connection.', hint: 'It may already have as many viewers as it allows.' },
  encoder: { title: (encoder: string) => `This FFmpeg does not have the encoder "${encoder}".`, hint: 'Choose another encoder for this camera\'s video.' },
  codecCamera: { title: (codec: string) => `The camera sends ${codec}, which this preview cannot show.`, hint: 'Choose What HomeKit gets to see the video as HomeKit gets it.' },
  codecCopied: { title: (codec: string) => `The camera sends ${codec}, and the video is passed through. HomeKit needs H.264.`, hint: 'Let FFmpeg convert the video: choose an encoder instead of copy.' },
  noSound: { title: 'The camera\'s stream has no sound.', hint: 'Turn sound off for this camera, or turn it on in the camera.' },
  unreadable: 'The stream could not be understood.',
  noPicture: 'Connected, but no picture arrived.',
  ffmpegMissing: {
    title: (path?: string) => path ? `FFmpeg was not found at ${path}.` : 'FFmpeg was not found.',
    hint: 'Check the FFmpeg path in the plugin\'s settings.',
  },
  slowBrowser: {
    title: 'This browser cannot decode the video fast enough.',
    hardware: 'Choose a smaller picture under Simulate.',
    browser: 'Choose a smaller picture under Simulate, or open the Homebridge UI over HTTPS to use the hardware decoder.',
  },
  noPlayer: { title: 'This browser cannot play the preview.', hint: 'Use a current Chrome, Edge, Firefox or Safari.' },
  undecodableCamera: { title: 'The camera\'s video could not be decoded.', hint: 'Try What HomeKit gets, where FFmpeg encodes the video unless this camera copies it.' },
  undecodable: { title: 'The video could not be decoded.', hint: 'If this camera copies its video, let FFmpeg encode it: choose an encoder instead of copy.' },
  other: 'The preview failed.',
}

/**
 * Why a preview failed, and what to do about it. Where the camera's video is passed through to
 * HomeKit as well, there is no converted one to look at instead.
 */
export function failureText(failure: { kind: FailureKind, host?: string, encoder?: string, codec?: string, path?: string }, mode: PreviewMode, player?: PlayerName, passedThrough = false): { title: string, hint?: string } {
  const t = failureTexts
  switch (failure.kind) {
    case 'auth':
      return { ...t.auth }
    case 'unreachable':
      return { title: t.unreachable.title(failure.host), hint: t.unreachable.hint }
    case 'not-found':
      return { ...t.notFound }
    case 'busy':
      return { ...t.busy }
    case 'encoder':
      return { title: t.encoder.title(failure.encoder ?? '?'), hint: t.encoder.hint }
    case 'h265':
    case 'not-h264': {
      const codec = failure.kind === 'h265' ? 'H.265' : codecName(failure.codec ?? '')
      const texts = mode === 'camera' ? t.codecCamera : t.codecCopied
      return { title: texts.title(codec), hint: passedThrough ? undefined : texts.hint }
    }
    case 'no-sound':
      return { ...t.noSound }
    case 'unreadable':
      return { title: t.unreadable, hint: t.rtspTcp }
    case 'no-picture':
      return { title: t.noPicture, hint: t.rtspTcp }
    case 'ffmpeg-missing':
      return { title: t.ffmpegMissing.title(failure.path), hint: t.ffmpegMissing.hint }
    case 'slow-browser':
      return { title: t.slowBrowser.title, hint: player === 'hardware' ? t.slowBrowser.hardware : t.slowBrowser.browser }
    case 'no-player':
      return { ...t.noPlayer }
    case 'undecodable':
      return passedThrough ? { title: t.undecodableCamera.title } : { ...(mode === 'camera' ? t.undecodableCamera : t.undecodable) }
    default:
      return { title: t.other }
  }
}

/** A codec as people know it, from FFmpeg's name for it. */
export function codecName(codec: string): string {
  const names: Record<string, string> = {
    h264: 'H.264',
    hevc: 'H.265',
    aac: 'AAC',
    opus: 'Opus',
    mjpeg: 'MJPEG',
    mpeg4: 'MPEG-4',
    pcm_mulaw: 'G.711 µ-law',
    pcm_alaw: 'G.711 A-law',
    libx264: 'H.264',
    libfdk_aac: 'AAC',
    rawvideo: previewText.uncompressed,
    wrapped_avframe: previewText.uncompressed,
    pcm_s16le: 'PCM',
  }
  return names[codec] ?? codec.toUpperCase()
}

/** Send Test Motion, Ring Test Doorbell and Send to HomeKit: events for the running plugin. */
export const triggerText = {
  motion: 'Send Test Motion',
  doorbell: 'Ring Test Doorbell',
  hint: 'Tests the running plugin. Save and restart first if this camera is new.',
  saveFirst: 'Save and restart Homebridge first. The running plugin does not know this camera yet.',
  noChannel: 'Turn on Events over HTTP in Plugin Settings, save and restart to test from here.',
  motionOff: 'The saved camera has no motion sensor. Turn it on, save and restart to test it.',
  doorbellOff: 'The saved camera is not a doorbell. Turn the doorbell on, save and restart to test it.',
  sending: 'Sending…',
  sentHttp: (message: string) => message ? `The plugin answered: ${message}` : 'The plugin took the event.',
  sentMqtt: (host: string, topic: string) => `Sent to the broker at ${host} on ${topic}. HomeKit shows it if the running plugin is connected to the broker.`,
  failed: {
    'no-camera': () => 'The saved settings have no camera of this name. Save and restart Homebridge first.',
    'no-channel': () => 'Turn on Events over HTTP in Plugin Settings, save and restart to test from here.',
    'pattern-only': () => 'This event\'s MQTT trigger is a pattern, so there is no message to send. Turn on Events over HTTP to test from here.',
    'not-running': (port?: number) => `Nothing answered on port ${port} of this computer. If Events over HTTP was saved since Homebridge started, restart it.`,
    'timeout': (port?: number) => `The plugin did not answer on port ${port} in time.`,
    'token': () => 'The running plugin turned down the saved token. If the token was changed since Homebridge started, restart it.',
    'forbidden': () => 'The running plugin turned down the request.',
    'plugin': (_port?: number, message?: string) => `The plugin answered: ${message} If this camera was saved since Homebridge started, restart it.`,
    'other': (_port?: number, message?: string) => `The event did not reach the plugin${message ? ` (${message})` : ''}.`,
  } satisfies Record<Exclude<TriggerFailureKind, 'mqtt'>, (port?: number, message?: string) => string>,
}

/** Share a Working Configuration, in Plugin Settings: a camera's settings as a page for docs/_configs. */
export const shareText = {
  open: 'Share a Working Configuration',
  intro: 'Share a camera that works, so others with the same model set theirs up quicker. The page writes its settings with USERNAME, PASSWORD and CAMERA-IP in place of yours. Read the text, then copy it and post it yourself, for example as a new page in docs/_configs on GitHub. The plugin sends nothing.',
  camera: 'Camera',
  unnamed: '(no name)',
  title: 'Brand and model',
  titlePlaceholder: 'Such as Reolink RLC-410W',
  titleMissing: 'Enter the camera\'s brand and model.',
  comment: 'How you run it',
  commentPlaceholder: 'Such as Homebridge on a Raspberry Pi 4',
  notes: 'Notes',
  notesPlaceholder: 'What works, and what to know',
  text: 'The text to share',
  left: 'Left out',
  reasons: {
    unreadable: 'the page cannot read it part by part, so it cannot tell what in it is yours',
    secret: (key: string) => `it carries ${key}=, which may be a key to your camera`,
    privateValue: (key: string) => `its ${key} value may be yours`,
    addressInPath: 'it has an address after the host',
    portNotNumber: 'its port is not a number',
    localFile: 'it is a file or device on this computer',
    private: 'it holds an address or a value of yours',
    notShared: 'it is not one of the camera\'s settings this page shares',
  },
  refused: (reason: string) => `Nothing to share: the stream address cannot be written without what is yours, because ${reason}.`,
  own: 'The text holds this camera\'s password, user name, address or serial number. Take it out of what you typed before you copy.',
  copy: 'Copy',
  copied: 'Copied. Paste it where you share it.',
  copyFailed: 'The browser did not let the page copy. Select the text and copy it.',
}

/** Every text above, by its name: what a translation gives in its own language. */
const texts = {
  text,
  unsavedText,
  blockedTexts,
  offerText,
  cameraTabText,
  statusText,
  onvifPanelText,
  videoTabText,
  soundTabText,
  motionTabText,
  onvifEventsText,
  recordingTabText,
  modernFormText,
  snapshotsTabText,
  advancedTabText,
  addText,
  modelText,
  catalogText,
  shareText,
  clockTexts,
  onvifAddText,
  streamText,
  fieldText,
  editorText,
  checkText,
  settingsText,
  snapshotText,
  previewText,
  failureTexts,
  triggerText,
}

/** The shape of the English texts, with any words where they have words. */
type Translated<T> = T extends (...args: infer A) => infer R
  ? (...args: A) => Translated<R>
  : T extends string
    ? string
    : T extends object
      ? { [K in keyof T]: Translated<T[K]> }
      : T

/** Every text of the page in another language. */
export type Translation = Translated<typeof texts>

/** The languages the page can show. */
export type Language = 'en' | 'zh-TW'

/**
 * The page's language for the code the Homebridge UI gives for its own, such as `zh-TW`:
 * Traditional Chinese for zh-TW (or zh-Hant), English for any other.
 */
export function pageLanguage(code: unknown): Language {
  return typeof code === 'string' && /^zh[-_](?:tw|hant)(?:$|[-_])/i.test(code) ? 'zh-TW' : 'en'
}

type Tree = Record<string, unknown>

function isTree(value: unknown): value is Tree {
  return typeof value === 'object' && value !== null
}

function copyTree<T>(tree: T): T {
  if (!isTree(tree)) {
    return tree
  }
  const copy: Tree = Array.isArray(tree) ? [] as unknown as Tree : {}
  for (const [key, value] of Object.entries(tree)) {
    copy[key] = copyTree(value)
  }
  return copy as T
}

/** Writes `source` over `target`, key by key, so that every object stays the one modules imported. */
function pour(target: Tree, source: Tree): void {
  for (const [key, value] of Object.entries(source)) {
    const current = target[key]
    if (isTree(value) && isTree(current)) {
      pour(current, value)
    } else {
      target[key] = value
    }
  }
}

let shown: Language = 'en'

/** The language the page shows now, for dates and times. */
export function shownLanguage(): Language {
  return shown
}

/** The English texts as written above, kept apart from the ones the page shows; translations are checked against them. */
export const englishTexts: Translation = copyTree(texts)

/**
 * Puts a language's texts in place of the ones above, and answers the language now shown. Call it
 * before the page is drawn: the page reads its texts as it draws. The Traditional Chinese texts are
 * a file of their own, fetched only for that language; if that fails, the page stays in English.
 */
export async function setLanguage(language: Language): Promise<Language> {
  let translation = englishTexts
  if (language === 'zh-TW') {
    try {
      translation = (await import('./strings.zh-TW.js')).zhTW
    } catch {
      language = 'en'
    }
  }
  pour(texts as unknown as Tree, translation as unknown as Tree)
  shown = language
  return language
}
