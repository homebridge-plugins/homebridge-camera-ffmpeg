import type { CameraEventMessage } from './match.js'
import type { OnvifTopicRule } from './topics.js'

import { describe, expect, it } from 'vitest'

import { eventOrigin, isPress, judgeEvent, matchRules, stateFor, topicMatches } from './match.js'
import { autoRules, configuredRules, isStatusTopic, knownTopic, normalizeTopic } from './topics.js'

function event(topic: string, data: Record<string, string> = {}, extra: Partial<CameraEventMessage> = {}): CameraEventMessage {
  return {
    topic,
    operation: 'Changed',
    source: [{ name: 'VideoSourceConfigurationToken', value: 'VideoSource_1' }],
    data: Object.entries(data).map(([name, value]) => ({ name, value })),
    ...extra,
  }
}

describe('topics', () => {
  it.each([
    ['tns1:RuleEngine/CellMotionDetector/Motion', 'RuleEngine/CellMotionDetector/Motion'],
    ['tns1:RuleEngine/tnsaxis:CellMotionDetector/Motion/', 'RuleEngine/CellMotionDetector/Motion'],
    ['tns1:VideoSource/MotionAlarm/.', 'VideoSource/MotionAlarm'],
    [' tnsxyz:Device/Trigger/DigitalInput ', 'Device/Trigger/DigitalInput'],
    ['RuleEngine/MyRuleDetector/Visitor', 'RuleEngine/MyRuleDetector/Visitor'],
    ['/', ''],
  ])('writes %s as %s', (raw, path) => {
    expect(normalizeTopic(raw)).toBe(path)
  })

  it('knows a topic, and the topics below one', () => {
    expect(knownTopic('tns1:RuleEngine/CellMotionDetector/Motion')).toMatchObject({ kind: 'motion', item: 'IsMotion' })
    expect(knownTopic('tns1:VideoSource/GlobalSceneChange/ImagingService')).toMatchObject({ kind: 'other', item: 'State' })
    expect(knownTopic('tns1:RuleEngine/CellMotionDetectorX')).toBeUndefined()
  })

  it.each([
    ['tns1:Monitoring/ProcessorUsage', true],
    ['tns1:Monitoring/OperatingTime/LastReset', true],
    ['tns1:Device/HardwareFailure/StorageFailure', true],
    ['tns1:Device/Trigger/Relay', true],
    ['tns1:Device/Trigger/DigitalInput', false],
    ['tns1:VideoSource/MotionAlarm', false],
    ['tns1:VideoSource/ImageTooDark/ImagingService', false],
    ['tns1:RuleEngine/LineDetector/Crossed', false],
    ['tns1:MonitoringX/Motion', false],
    ['tnsxyz:Vendor/Something', false],
  ])('tells the camera\'s own state from what it sees: %s', (topic, status) => {
    expect(isStatusTopic(topic)).toBe(status)
  })

  it('reads the rules of the config, with prefixes and all, and drops what is not a rule', () => {
    expect(configuredRules([
      { topic: 'tns1:RuleEngine/CellMotionDetector/Motion', item: 'IsMotion', match: 'exact' },
      { topic: 'Visitor', match: 'contains', source: '' },
      { topic: 5 },
      { topic: '' },
      'x',
    ])).toEqual([
      { topic: 'RuleEngine/CellMotionDetector/Motion', item: 'IsMotion' },
      { topic: 'Visitor', match: 'contains' },
    ])
    expect(configuredRules(undefined)).toBeUndefined()
  })
})

describe('the built-in rules', () => {
  it('take the camera\'s most reliable motion topic, matched as a part of the topic', () => {
    expect(autoRules('motion', ['RuleEngine/CellMotionDetector/Motion', 'VideoSource/MotionAlarm'])).toEqual([{ topic: 'VideoSource/MotionAlarm', match: 'contains' }])
    expect(autoRules('motion', ['RuleEngine/CellMotionDetector/Motion', 'RuleEngine/MyRuleDetector/Visitor'])).toEqual([{ topic: 'CellMotionDetector/Motion', match: 'contains' }])
  })

  it('take every motion topic for a camera that does not say what it sends', () => {
    expect(autoRules('motion', []).map(rule => rule.topic)).toEqual(['VideoSource/MotionAlarm', 'CellMotionDetector/Motion', 'MotionRegionDetector/Motion', 'Trigger/MotionDetector'])
    expect(autoRules('motion', ['Device/Trigger/DigitalInput'])).toHaveLength(4)
  })

  it('know the doorbell by its visitor topic', () => {
    expect(autoRules('doorbell', ['RuleEngine/MyRuleDetector/Visitor'])).toEqual([{ topic: 'MyRuleDetector/Visitor', match: 'contains' }])
  })
})

describe('matching an event', () => {
  const cell: OnvifTopicRule = { topic: 'RuleEngine/CellMotionDetector/Motion' }

  // Rule, event, expected state; "none" when the rule matches but says neither.
  it.each<[string, OnvifTopicRule, CameraEventMessage, string | undefined]>([
    ['a picked topic, on', cell, event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'true' }), 'start'],
    ['a picked topic, off', cell, event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'false' }), 'end'],
    ['a picked topic with another prefix', cell, event('tt:RuleEngine/tnsaxis:CellMotionDetector/Motion', { IsMotion: '1' }), 'start'],
    ['a picked topic is matched whole', cell, event('tns1:RuleEngine/CellMotionDetector/MotionX', { IsMotion: 'true' }), undefined],
    ['a picked topic does not match a longer one', cell, event('tns1:RuleEngine/CellMotionDetector/Motion/Extra', { IsMotion: 'true' }), undefined],
    ['a built-in rule matches a part', { topic: 'MyRuleDetector/Visitor', match: 'contains' }, event('tns1:RuleEngine/MyRuleDetector/Visitor', { State: 'true' }), 'start'],
    ['the rule\'s own item', { topic: 'VideoSource/MotionAlarm', item: 'Active' }, event('tns1:VideoSource/MotionAlarm', { State: 'true', Active: 'false' }), 'end'],
    ['the known item of the topic', { topic: 'VideoSource/MotionAlarm' }, event('tns1:VideoSource/MotionAlarm', { State: 'false', Other: 'true' }), 'end'],
    ['the only on/off item', { topic: 'Some/Thing' }, event('tns1:Some/Thing', { Level: '3', Alarm: 'on' }), 'start'],
    ['no on/off item: every event starts', { topic: 'RuleEngine/LineDetector/Crossed' }, event('tns1:RuleEngine/LineDetector/Crossed', { ObjectId: '7' }), 'start'],
    ['two on/off items and none named', { topic: 'Some/Thing' }, event('tns1:Some/Thing', { A: 'true', B: 'false' }), 'none'],
    ['the video source of a recorder', { topic: 'VideoSource/MotionAlarm', source: 'VideoSource_2' }, event('tns1:VideoSource/MotionAlarm', { State: 'true' }), undefined],
    ['the right video source', { topic: 'VideoSource/MotionAlarm', source: 'VideoSource_1' }, event('tns1:VideoSource/MotionAlarm', { State: 'true' }), 'start'],
  ])('%s', (_what, rule, message, state) => {
    expect(matchRules([rule], message)?.state).toBe(state)
  })

  it('knows which events can have a stop: not a line crossing, nor a figure of the device\'s', () => {
    const state = (message: CameraEventMessage): unknown => stateFor({ topic: message.topic }, message)
    expect(state(event('tns1:RuleEngine/LineDetector/Crossed', { ObjectId: '7' }))).toEqual({ state: 'start', stops: false })
    expect(state(event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'false' }))).toMatchObject({ state: 'end', stops: true })
    // 0 and 1 are loads, not off and on.
    expect(state(event('tns1:Monitoring/ProcessorUsage', { Value: '0' }))).toEqual({ state: 'start', stops: false })
    expect(state(event('tns1:Monitoring/ProcessorUsage', { Value: '37' }))).toEqual({ state: 'start', stops: false })
  })

  it('tells one detector from another by topic and source, whatever the data', () => {
    const cell = event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'true' })
    expect(eventOrigin(cell)).toBe(eventOrigin(event('RuleEngine/tnsaxis:CellMotionDetector/Motion/', { IsMotion: 'false' })))
    expect(eventOrigin(cell)).not.toBe(eventOrigin({ ...cell, source: [{ name: 'VideoSourceConfigurationToken', value: 'VideoSource_2' }] }))
    expect(eventOrigin(cell)).not.toBe(eventOrigin(event('tns1:VideoSource/MotionAlarm')))
  })

  it('names the item it read, and the first rule that matched', () => {
    expect(stateFor(cell, event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'true' }))).toEqual({ state: 'start', item: 'IsMotion', stops: true })
    expect(matchRules([{ topic: 'Other' }, cell, { topic: 'CellMotion', match: 'contains' }], event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'true' }))?.rule).toBe(1)
    expect(topicMatches({ topic: '' }, 'anything')).toBe(false)
  })

  it('never counts a repeated state as a press, nor a deleted one at all', () => {
    const rules = { motion: [cell], doorbell: [{ topic: 'Visitor', match: 'contains' as const }] }
    const initialized = judgeEvent(event('tns1:RuleEngine/MyRuleDetector/Visitor', { State: 'true' }, { operation: 'Initialized' }), rules)
    expect(initialized.doorbell).toMatchObject({ state: 'start', initialized: true })
    expect(isPress(initialized.doorbell)).toBe(false)
    expect(isPress(judgeEvent(event('tns1:RuleEngine/MyRuleDetector/Visitor', { State: 'true' }), rules).doorbell)).toBe(true)
    expect(isPress(judgeEvent(event('tns1:RuleEngine/MyRuleDetector/Visitor', { State: 'false' }), rules).doorbell)).toBe(false)
    expect(judgeEvent(event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'true' }, { operation: 'Deleted' }), rules)).toEqual({})
    expect(judgeEvent(event('tns1:RuleEngine/CellMotionDetector/Motion', { IsMotion: 'true' }), { doorbell: rules.doorbell })).toEqual({})
  })
})
