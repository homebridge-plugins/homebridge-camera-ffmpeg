/**
 * ONVIF event topics: how the plugin writes them, which ones it knows, and the rules it uses when
 * the config names none. Shared by the plugin and the settings page, so that the page's dry run
 * judges an event as the plugin will.
 *
 * Plain data and functions only: the settings page imports this file.
 */

/** One event that counts: a topic, as a path without namespace prefixes. */
export interface OnvifTopicRule {
  /** Such as RuleEngine/CellMotionDetector/Motion. */
  topic: string
  /** The data item that says on or off, such as IsMotion. */
  item?: string
  /** The video source token, for a recorder with several cameras. */
  source?: string
  /** The whole topic (the default), or any topic that contains it. */
  match?: 'exact' | 'contains'
}

export type TopicKind = 'motion' | 'doorbell' | 'other'

export interface KnownTopic {
  /** The topic without prefixes; it also covers the topics below it. */
  topic: string
  kind: TopicKind
  /** The data item that says on or off, when the topic has one. */
  item?: string
}

/**
 * The topics the settings page names, from the ONVIF specs and from other projects' code. Which
 * brands send which is not verified on cameras; the hardware checklist covers it.
 */
export const KNOWN_TOPICS: ReadonlyArray<KnownTopic> = [
  { topic: 'VideoSource/MotionAlarm', kind: 'motion', item: 'State' },
  { topic: 'RuleEngine/CellMotionDetector/Motion', kind: 'motion', item: 'IsMotion' },
  { topic: 'RuleEngine/MotionRegionDetector/Motion', kind: 'motion', item: 'State' },
  { topic: 'Device/Trigger/MotionDetector', kind: 'motion' },
  { topic: 'RuleEngine/MyRuleDetector/Visitor', kind: 'doorbell', item: 'State' },
  { topic: 'RuleEngine/MyRuleDetector/PeopleDetect', kind: 'other', item: 'State' },
  { topic: 'RuleEngine/MyRuleDetector/VehicleDetect', kind: 'other', item: 'State' },
  { topic: 'RuleEngine/MyRuleDetector/DogCatDetect', kind: 'other', item: 'State' },
  { topic: 'RuleEngine/MyRuleDetector/FaceDetect', kind: 'other', item: 'State' },
  { topic: 'RuleEngine/MyRuleDetector/Package', kind: 'other', item: 'State' },
  { topic: 'RuleEngine/PeopleDetector/People', kind: 'other', item: 'IsPeople' },
  { topic: 'RuleEngine/FieldDetector/ObjectsInside', kind: 'other', item: 'IsInside' },
  { topic: 'RuleEngine/LineDetector/Crossed', kind: 'other' },
  { topic: 'RuleEngine/ObjectDetection/Object', kind: 'other' },
  { topic: 'RuleEngine/TamperDetector/Tamper', kind: 'other' },
  { topic: 'Device/Trigger/DigitalInput', kind: 'other', item: 'LogicalState' },
  { topic: 'VideoSource/GlobalSceneChange', kind: 'other', item: 'State' },
  { topic: 'VideoSource/ImageTooDark', kind: 'other', item: 'State' },
  { topic: 'VideoSource/ImageTooBright', kind: 'other', item: 'State' },
  { topic: 'VideoSource/ImageTooBlurry', kind: 'other', item: 'State' },
  { topic: 'Monitoring/ProcessorUsage', kind: 'other' },
  { topic: 'Monitoring/OperatingTime', kind: 'other' },
  { topic: 'Device/HardwareFailure', kind: 'other' },
]

/**
 * The branches of ONVIF's topics that say how a device is doing, such as its processor load, its
 * storage or a changed setting: nothing the camera saw or heard. Some cameras send one every minute.
 */
const STATUS_BRANCHES = ['Monitoring', 'Device/HardwareFailure', 'Device/OperationMode', 'Device/Trigger/Relay', 'Configuration', 'Media', 'Receiver', 'RecordingConfig', 'RecordingHistory', 'AdvancedSecurity', 'UserAlarm']

/**
 * A topic as the plugin writes and compares it: without the namespace prefix of each part, which
 * is only a name the camera's answer gives its namespace, and without a trailing / or /.
 * tns1:RuleEngine/tnsaxis:CellMotionDetector/Motion/ becomes RuleEngine/CellMotionDetector/Motion.
 */
export function normalizeTopic(topic: string): string {
  const parts = topic.trim().split('/').map(part => part.trim().replace(/^[^:]*:/, ''))
  while (parts.length > 0 && (parts[parts.length - 1] === '' || parts[parts.length - 1] === '.')) {
    parts.pop()
  }
  while (parts.length > 0 && parts[0] === '') {
    parts.shift()
  }
  return parts.join('/')
}

/** What the plugin knows of a topic: the entry for it, or for a topic above it. */
export function knownTopic(topic: string): KnownTopic | undefined {
  const path = normalizeTopic(topic)
  return KNOWN_TOPICS.find(known => path === known.topic || path.startsWith(`${known.topic}/`))
}

/** Whether a topic says how the camera is doing rather than what it sees: no motion, and no press. */
export function isStatusTopic(topic: string): boolean {
  const path = normalizeTopic(topic)
  return STATUS_BRANCHES.some(branch => path === branch || path.startsWith(`${branch}/`))
}

/** Parts of the topics that mean motion, the more reliable first. */
const AUTO_MOTION = ['VideoSource/MotionAlarm', 'CellMotionDetector/Motion', 'MotionRegionDetector/Motion', 'Trigger/MotionDetector']
/** Parts of the topics that mean a press of the doorbell. */
const AUTO_DOORBELL = ['MyRuleDetector/Visitor']

/**
 * The built-in rules, used when the config names no topics. They match any topic that contains
 * them, so that a camera that adds a part to the path still matches. For motion, the first that
 * the camera offers; all of them for a camera that does not say what it offers.
 */
export function autoRules(kind: 'motion' | 'doorbell', offered: ReadonlyArray<string> = []): Array<OnvifTopicRule> {
  const parts = kind === 'motion' ? AUTO_MOTION : AUTO_DOORBELL
  const topics = offered.map(normalizeTopic)
  const first = parts.find(part => topics.some(topic => topic.includes(part)))
  const chosen = kind === 'motion' && first !== undefined ? [first] : parts
  return chosen.map(topic => ({ topic, match: 'contains' }))
}

/** The rules of the config, written by hand or by the page, as the plugin compares them. */
export function configuredRules(rules: unknown): Array<OnvifTopicRule> | undefined {
  if (!Array.isArray(rules)) {
    return undefined
  }
  return rules
    .filter((rule): rule is Record<string, unknown> => typeof rule === 'object' && rule !== null && typeof (rule as Record<string, unknown>).topic === 'string')
    .map(rule => ({
      topic: normalizeTopic(rule.topic as string),
      ...(typeof rule.item === 'string' && rule.item !== '' && { item: rule.item }),
      ...(typeof rule.source === 'string' && rule.source !== '' && { source: rule.source }),
      ...(rule.match === 'contains' && { match: 'contains' as const }),
    }))
    .filter(rule => rule.topic !== '')
}
