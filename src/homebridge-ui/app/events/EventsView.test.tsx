// @vitest-environment happy-dom
import type { ArrivedEvent } from '../../protocol.js'
import type { Page } from '../editor/harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ONVIF_EVENT, ONVIF_PATHS } from '../../protocol.js'
import { mountPage } from '../editor/harness.test.helper.js'
import { onvifEventsText as t } from '../strings.js'
import { cameraRules, listedTopics, rulesWith } from './judge.js'

const ADDRESS = 'http://192.168.1.40/onvif/device_service'
const PORCH = {
  name: 'Porch',
  motion: true,
  doorbell: true,
  videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.40:554/main' },
  onvif: { address: ADDRESS, username: 'admin', password: 'Porch-pw', profile: 'Profile_1', events: true },
}
const GARAGE = { name: 'Garage', motion: true, videoConfig: { source: '-i rtsp://192.168.1.41/live' }, onvif: { events: false } }
const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [PORCH, GARAGE] }]
const CELL = 'tns1:RuleEngine/CellMotionDetector/Motion'
const VISITOR = 'tns1:RuleEngine/MyRuleDetector/Visitor'
const INPUT = 'tns1:Device/Trigger/DigitalInput'
const PEOPLE = 'tns1:RuleEngine/MyRuleDetector/PeopleDetect'
const DARK = 'tns1:VideoSource/ImageTooDark/ImagingService'
const LOAD = 'tns1:Monitoring/ProcessorUsage'

function event(topic: string, data: Record<string, string>, at: number, operation: 'Changed' | 'Initialized' = 'Changed'): ArrivedEvent {
  return { topic, operation, source: [{ name: 'VideoSourceConfigurationToken', value: 'VideoSource_1' }], data: Object.entries(data).map(([name, value]) => ({ name, value })), at }
}

describe('the camera\'s own detection', () => {
  let page: Page
  let requests: Array<[string, any]>
  let tickets: Array<string>

  async function open(name: string, answers: Partial<Record<string, (body: any) => unknown>> = {}, config: Array<Record<string, unknown>> = CONFIG): Promise<void> {
    requests = []
    tickets = []
    page = await mountPage(config, (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: any) => {
        requests.push([path, body])
        if (path === ONVIF_PATHS.listen) {
          tickets.push(body.ticket)
        }
        const answer = answers[path] ?? {
          [ONVIF_PATHS.listen]: () => ({ ok: true, state: 'listening', topics: [CELL.slice(5), VISITOR.slice(5), INPUT.slice(5)] }),
          [ONVIF_PATHS.motionEnd]: () => ({ ok: true, proven: false }),
          [ONVIF_PATHS.listenBeat]: () => ({ ok: true, listening: true }),
          [ONVIF_PATHS.listenStop]: () => ({ ok: true }),
          [ONVIF_PATHS.listenSync]: () => ({ ok: true, done: true }),
        }[path]
        return answer?.(body) ?? {}
      })
    })
    await page.open(name)
    await page.tab('Motion & Doorbell')
  }
  async function settle(ms = 0): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  async function send(data: Record<string, unknown>): Promise<void> {
    await act(async () => {
      page.homebridge.dispatchEvent(new MessageEvent(ONVIF_EVENT, { data: { ticket: tickets.at(-1), ...data } }))
    })
  }
  const view = (): HTMLElement => page.root.querySelector<HTMLElement>('.cf-events')!
  const rows = (): Array<string> => [...view().querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].slice(1, 4).map(cell => cell.textContent).join(' | '))
  /** The events listed, by name, with the sensors ticked for each. */
  const choices = (): Record<string, string> => Object.fromEntries([...view().querySelectorAll('.cf-event-choice')].map(row => [
    row.querySelector('.cf-event-choice-name')!.textContent!,
    [...row.querySelectorAll<HTMLInputElement>('input')].filter(input => input.checked).map(input => input.getAttribute('aria-label')!.split(':')[0]).join(' '),
  ]))
  const box = (use: string, name: string): HTMLInputElement => page.field(t.tick(use, name))
  const summary = (): Array<string | null> => [...view().querySelectorAll('.cf-event-summary dd')].map(line => line.textContent)
  const listen = async (): Promise<void> => {
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    await send({ t: 'listening' })
  }
  const showLog = async (): Promise<void> => page.click([...view().querySelectorAll<HTMLElement>('.cf-collapse-toggle')].at(-1)!)
  const onvifOf = (index = 0): Record<string, unknown> => page.camera(index).onvif as Record<string, unknown>

  afterEach(async () => page.close())

  it('asks a camera that is not linked to be linked first', async () => {
    await open('Garage')
    expect(page.root.textContent).toContain(t.needsSetup)
    await page.click(page.button(t.title)!)
    expect(page.root.textContent).toContain(t.needsLink)
  })

  it('sets how motion ends, and resets what the plugin found', async () => {
    await open('Porch', { [ONVIF_PATHS.motionEnd]: () => ({ ok: true, proven: true }), [ONVIF_PATHS.motionEndReset]: () => ({ ok: true, reset: true }) })
    await settle()
    expect(page.root.textContent).toContain(`${t.motionTrigger}${t.usual}`)
    expect(page.root.textContent).toContain(t.proven)

    await page.click(page.button(t.reset)!)
    await settle()
    expect(requests.find(([path]) => path === ONVIF_PATHS.motionEndReset)?.[1]).toEqual({ name: 'Porch' })
    expect(page.root.textContent).toContain(t.resetDone)

    await page.type(page.field(t.hold), '20')
    expect(onvifOf()).toMatchObject({ motion: { hold: 20 } })
    await page.choose(page.field(t.motionEnds) as unknown as HTMLSelectElement, 'timer')
    expect(onvifOf()).toMatchObject({ motion: { hold: 20, end: 'timer' } })
    await page.choose(page.field(t.motionEnds) as unknown as HTMLSelectElement, 'auto')
    expect(onvifOf().motion).toEqual({ hold: 20 })

    await page.type(page.field(t.join), '0')
    expect(onvifOf().motion).toEqual({ hold: 20, join: 0 })
    await page.type(page.field(t.join), '10')
    expect(onvifOf().motion).toEqual({ hold: 20 })
    // The timer ignores the camera's stops, so there is nothing to wait after.
    await page.choose(page.field(t.motionEnds) as unknown as HTMLSelectElement, 'timer')
    expect(page.root.textContent).not.toContain(t.join)
  })

  it('listens, lists each event once with what it counts for, and logs what each would do', async () => {
    await open('Porch')
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    expect(requests.find(([path]) => path === ONVIF_PATHS.listen)?.[1]).toMatchObject({ address: ADDRESS, username: 'admin', password: 'Porch-pw', pluginListens: true, anyway: false })
    await send({ t: 'listening' })
    expect(view().textContent).toContain(t.waiting)
    // What counts comes first, before anything arrived.
    expect(choices()).toEqual({ 'Cell motion detection': t.motion, 'Doorbell pressed': t.doorbell, 'Digital input': '' })
    expect(Object.keys(choices())).toEqual(['Cell motion detection', 'Doorbell pressed', 'Digital input'])
    expect(summary()).toEqual([`Cell motion detection${t.automatic}`, `Doorbell pressed${t.automatic}`])

    const start = Date.now()
    await send({ t: 'events', events: [
      event(VISITOR, { State: 'true' }, start, 'Initialized'),
      event(CELL, { IsMotion: 'true' }, start + 1000),
      event(CELL, { IsMotion: 'false' }, start + 9000),
      event(INPUT, { LogicalState: 'true' }, start + 10_000),
    ] })
    // A state the camera repeats is not seen as an event; the rest say when and what.
    const lines = [...view().querySelectorAll('.cf-event-choice')].map(row => row.querySelector('.cf-event-choice-when')!.textContent)
    expect(lines[0]).toMatch(/^Last seen .*Off$/)
    expect(lines[1]).toBe(t.notSeen)
    expect(lines[2]).toMatch(/^Last seen .*On$/)
    expect(view().querySelectorAll('.cf-event-light')).toHaveLength(2)

    await showLog()
    await send({ t: 'events', events: [event(VISITOR, { State: 'true' }, start + 11_000)] })
    expect(rows()).toEqual([
      `Doorbell pressed${VISITOR} | State trueVideoSource_1 | ${t.would.doorbell}`,
      `Digital input${INPUT} | LogicalState trueVideoSource_1 | ${t.would.none}`,
      `Cell motion detection${CELL} | IsMotion falseVideoSource_1 | ${t.would.timerEnds}`,
      `Cell motion detection${CELL} | IsMotion trueVideoSource_1 | ${t.would.motionOn}`,
      `Doorbell pressed${t.initialized}${VISITOR} | State trueVideoSource_1 | ${t.would.repeatedState}`,
    ])
    expect(view().querySelectorAll('tbody tr.cf-event-hit')).toHaveLength(4)
    // The stop came 8 s after the start: the camera reports when motion stops.
    expect(view().textContent).toContain(t.stopsSeen([8]))
    await page.click(page.button(t.useStops)!)
    expect(onvifOf()).toMatchObject({ motion: { end: 'camera' } })
    expect(rows()[2]).toContain(t.would.motionOff(10))
    expect(view().textContent).toContain(t.usingStops)

    // The digital input as the doorbell button, in place of the usual event.
    await page.click(box(t.doorbell, 'Digital input'))
    expect(onvifOf().doorbell).toEqual({ topics: [{ topic: 'RuleEngine/MyRuleDetector/Visitor', item: 'State' }, { topic: 'Device/Trigger/DigitalInput', item: 'LogicalState' }] })
    await page.click(box(t.doorbell, 'Doorbell pressed'))
    expect(onvifOf().doorbell).toEqual({ topics: [{ topic: 'Device/Trigger/DigitalInput', item: 'LogicalState' }] })
    expect(choices()).toEqual({ 'Cell motion detection': t.motion, 'Doorbell pressed': '', 'Digital input': t.doorbell })
    expect(summary()[1]).toBe(`Digital input${t.useUsual}`)
    expect(rows()[0]).toContain(t.would.none)
    expect(rows()[1]).toContain(t.would.doorbell)
    await page.click(page.field(t.useUsualLabel(t.doorbell)))
    expect(onvifOf().doorbell).toBeUndefined()
    expect(choices()['Doorbell pressed']).toBe(t.doorbell)

    await page.click(page.button(t.done)!)
    expect(requests.at(-1)).toEqual([ONVIF_PATHS.listenStop, { ticket: tickets[0] }])
    expect(page.button(t.chooseEvents)).toBeDefined()
  })

  it('says which stop leaves motion on, and how long an event without a stop keeps it', async () => {
    const LINE = 'tns1:RuleEngine/LineDetector/Crossed'
    const topics = [CELL, PEOPLE, LINE].map(topic => ({ topic: topic.slice(5) }))
    await open('Porch', {}, [{ platform: 'Camera-ffmpeg', cameras: [{ ...PORCH, onvif: { ...PORCH.onvif, motion: { end: 'camera', hold: 20, join: 0, topics } } }] }])
    await listen()
    await showLog()
    const start = Date.now()
    await send({ t: 'events', events: [
      event(CELL, { IsMotion: 'true' }, start),
      event(PEOPLE, { State: 'true' }, start + 1000),
      event(CELL, { IsMotion: 'false' }, start + 5000),
      event(PEOPLE, { State: 'false' }, start + 6000),
      event(CELL, { IsMotion: 'true' }, start + 30_000),
      event(LINE, { ObjectId: '7' }, start + 31_000),
      event(CELL, { IsMotion: 'false' }, start + 32_000),
      event(CELL, { IsMotion: 'true' }, start + 60_000),
      event(CELL, { IsMotion: 'false' }, start + 61_000),
    ] })
    expect(rows().map(row => row.split(' | ')[2]).reverse()).toEqual([
      t.would.motionOn,
      t.would.motionOn,
      t.would.motionGoesOn,
      t.would.motionOff(0),
      t.would.motionOn,
      t.would.motionOnFor(20),
      t.would.motionGoesOn,
      t.would.motionOn,
      t.would.motionOff(0),
    ])
  })

  it('turns a sensor on when an event is ticked for it, and says so', async () => {
    await open('Porch', {}, [{ platform: 'Camera-ffmpeg', cameras: [{ ...PORCH, motion: false, doorbell: false }] }])
    expect(page.root.textContent).toContain(t.needsSensor)
    await listen()
    expect(Object.values(choices())).toEqual(['', '', ''])
    expect(summary()).toEqual([t.sensorOff.motion, t.sensorOff.doorbell])

    await page.click(box(t.motion, 'Cell motion detection'))
    expect(page.camera()).toMatchObject({ motion: true, onvif: { motion: { topics: [{ topic: 'RuleEngine/CellMotionDetector/Motion', item: 'IsMotion' }] } } })
    expect(page.camera().doorbell).toBe(false)
    expect(choices()['Cell motion detection']).toBe(t.motion)
    expect(summary()).toEqual([`Cell motion detection${t.useUsual}${t.turnedOn.motion}`, t.sensorOff.doorbell])
  })

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['with no key for the sensor', {}, {}],
    ['with the sensor set off', { doorbell: false }, {}],
    ['with a rule of its own', {}, { doorbell: { topics: [{ topic: 'Some/Other' }] } }],
  ])('leaves a camera as it was when the tick that turned a sensor on is taken back, %s', async (_name, sensor, rules) => {
    const camera: Record<string, unknown> = { ...PORCH, ...sensor, onvif: { ...PORCH.onvif, ...rules } }
    if (!('doorbell' in sensor)) {
      delete camera.doorbell
    }
    await open('Porch', {}, [{ platform: 'Camera-ffmpeg', cameras: [camera] }])
    await listen()
    await page.click(box(t.doorbell, 'Digital input'))
    expect(page.camera().doorbell).toBe(true)
    await page.click(box(t.doorbell, 'Digital input'))
    expect(page.camera()).toEqual(camera)
    expect(summary()[1]).toBe(t.sensorOff.doorbell)
  })

  it('counts no event once the last one is unticked, until the usual ones are asked for', async () => {
    await open('Porch')
    await listen()
    await page.click(box(t.motion, 'Cell motion detection'))
    expect(onvifOf().motion).toEqual({ topics: [] })
    expect(page.camera().motion).toBe(true)
    expect(choices()['Cell motion detection']).toBe('')
    expect(summary()[0]).toBe(`${t.noneCounts.motion}${t.useUsual}`)
    await page.click(page.button(t.done)!)
    expect(page.root.textContent).toContain(`${t.motionTrigger}${t.noEvent}`)

    await listen()
    expect(choices()['Cell motion detection']).toBe('')
    await page.click(page.field(t.useUsualLabel(t.motion)))
    expect(onvifOf().motion).toBeUndefined()
    expect(choices()['Cell motion detection']).toBe(t.motion)
  })

  it('keeps each row in its place and its element as events pour in', async () => {
    await open('Porch', { [ONVIF_PATHS.listen]: () => ({ ok: true, state: 'listening', topics: [DARK, CELL, INPUT].map(topic => topic.slice(5)) }) })
    await listen()
    expect(Object.keys(choices())).toEqual(['Cell motion detection', 'Digital input'])
    const before = box(t.motion, 'Digital input')
    const start = Date.now()
    // The same time for all: the camera may send several at once.
    await send({ t: 'events', events: [event(PEOPLE, { State: 'true' }, start), event(CELL, { IsMotion: 'true' }, start), event(CELL, { IsMotion: 'true' }, start), event(INPUT, { LogicalState: 'true' }, start)] })
    expect(Object.keys(choices())).toEqual(['Cell motion detection', 'Digital input', 'Person detected'])
    expect(box(t.motion, 'Digital input')).toBe(before)

    // The rest of what the camera offers comes in at the end, and goes again.
    await page.click(page.button(t.showMore(1))!)
    expect(Object.keys(choices())).toEqual(['Cell motion detection', 'Digital input', 'Person detected', 'Image too dark'])
    await page.click(page.button(t.showFewer)!)
    expect(Object.keys(choices())).toHaveLength(3)
    // Once ticked it stays.
    await page.click(page.button(t.showMore(1))!)
    await page.click(box(t.motion, 'Image too dark'))
    expect(Object.keys(choices())).toHaveLength(4)
    expect(page.button(t.showFewer)).toBeUndefined()
  })

  it('does not offer the camera\'s own state as an event to count, however often it comes', async () => {
    await open('Porch', { [ONVIF_PATHS.listen]: () => ({ ok: true, state: 'listening', topics: [LOAD, CELL, DARK].map(topic => topic.slice(5)) }) })
    await listen()
    await send({ t: 'events', events: [event(LOAD, { Value: '37' }, Date.now()), event(CELL, { IsMotion: 'true' }, Date.now())] })
    expect(Object.keys(choices())).toEqual(['Cell motion detection'])
    // Asked for, it comes last and says what it is.
    await page.click(page.button(t.showMore(2))!)
    expect(Object.keys(choices())).toEqual(['Cell motion detection', 'Image too dark', 'Processor load'])
    expect(view().textContent).toContain(t.statusHint)
    expect(view().querySelector('.cf-event-choice .cf-warning-line')).toBeNull()
    await page.click(box(t.motion, 'Processor load'))
    expect(view().querySelector('.cf-event-choice .cf-warning-line')?.textContent).toBe(t.statusHint)
  })

  it('warns on the tab about the camera\'s own state that counts, and takes it out', async () => {
    const topics = [{ topic: 'VideoSource/MotionAlarm', item: 'State' }, { topic: 'tns1:Monitoring/ProcessorUsage' }]
    await open('Porch', {}, [{ platform: 'Camera-ffmpeg', cameras: [{ ...PORCH, onvif: { ...PORCH.onvif, motion: { topics } } }] }])
    expect(page.root.textContent).toContain(t.statusCounts('Processor load'))
    await page.click(page.button(t.statusTakeOut)!)
    expect(onvifOf().motion).toEqual({ topics: [topics[0]] })
    expect(page.button(t.statusTakeOut)).toBeUndefined()
  })

  it('lists and takes out rules written by hand', async () => {
    const byHand = [{ topic: 'MyRuleDetector', match: 'contains', source: 'VideoSource_1' }, { topic: 'tns1:Some/Other' }]
    await open('Porch', { [ONVIF_PATHS.listen]: () => ({ ok: true, state: 'listening', topics: [CELL, PEOPLE, VISITOR].map(topic => topic.slice(5)) }) }, [{ platform: 'Camera-ffmpeg', cameras: [{ ...PORCH, onvif: { ...PORCH.onvif, motion: { topics: byHand } } }] }])
    await listen()
    expect(choices()).toMatchObject({ 'Person detected': t.motion, 'Doorbell pressed': `${t.motion} ${t.doorbell}`, 'Some/Other': t.motion, 'Cell motion detection': '' })
    await page.click(box(t.motion, 'Doorbell pressed'))
    // The rule for a part of the topic goes on taking the others it took.
    expect(onvifOf().motion).toEqual({ topics: [{ topic: 'RuleEngine/MyRuleDetector/PeopleDetect', item: 'State', source: 'VideoSource_1' }, { topic: 'tns1:Some/Other' }] })
    await page.click(box(t.motion, 'Some/Other'))
    expect(onvifOf().motion).toEqual({ topics: [{ topic: 'RuleEngine/MyRuleDetector/PeopleDetect', item: 'State', source: 'VideoSource_1' }] })
  })

  it('writes an event that already counts only once', () => {
    const camera = { motion: true, onvif: { motion: { topics: [{ topic: 'Motion', match: 'contains' }] } } }
    const rules = cameraRules(camera, [])
    const listed = listedTopics(rules, [CELL], [])
    expect(rulesWith('motion', listed[0], true, { rules, picked: rules.motion, listed, latest: new Map() })).toEqual(rules.motion)
  })

  it('asks first when the camera allows one listener, and says when listening stopped', async () => {
    await open('Porch', { [ONVIF_PATHS.listen]: body => (body.anyway ? { ok: true, state: 'listening', topics: [] } : { ok: true, state: 'confirm', maxPullPoints: 1 }) })
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    expect(view().textContent).toContain(t.confirm)
    // The question takes focus, on the answer that changes nothing.
    expect(document.activeElement?.textContent).toBe(t.cancel)

    await page.click(page.button(t.listenAnyway)!)
    await settle()
    expect(requests.filter(([path]) => path === ONVIF_PATHS.listen).map(([, body]) => body.anyway)).toEqual([false, true])
    await send({ t: 'lost', error: { kind: 'unreachable', message: 'Nothing answered at 192.168.1.40.' } })
    expect(view().textContent).toContain(t.state.lost)
    await send({ t: 'ended', reason: 'limit' })
    expect(view().textContent).toContain(t.limit)
    expect(page.button(t.listenAgain)).toBeDefined()
  })

  it('holds the log while paused, keeps the page\'s heartbeat, and stops when the camera refuses the password', async () => {
    await open('Porch', { [ONVIF_PATHS.listen]: () => ({ ok: false, error: { kind: 'auth', message: 'The camera refused the user name or password.' } }) })
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    expect(view().textContent).toContain(t.auth)
    expect(page.button(t.listenAgain)).toBeDefined()
    await page.close()

    await open('Porch')
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    await send({ t: 'listening' })
    await showLog()
    await page.click(page.button(t.pause)!)
    await send({ t: 'events', events: [event(CELL, { IsMotion: 'true' }, Date.now())] })
    expect(view().textContent).toContain(t.pausedCount(1))
    expect(rows()).toEqual([])
    // The list goes on: only the log is held.
    expect(view().querySelectorAll('.cf-event-choice-seen')).toHaveLength(1)
    await page.click(page.button(t.resume)!)
    expect(rows()).toHaveLength(1)
    await page.click(page.button(t.clear)!)
    expect(rows()).toEqual([])
    expect(view().textContent).toContain(t.logEmpty)
    await settle(5000)
    expect(requests.filter(([path]) => path === ONVIF_PATHS.listenBeat)).toHaveLength(1)
  })

  it.each<[string, () => unknown, number]>([
    ['the server no longer listens', () => ({ ok: true, listening: false }), 1],
    ['the server is gone', () => ({ ok: false, error: { kind: 'unknown', message: 'gone' } }), 3],
  ])('says that listening stopped when %s', async (_, beat, beats) => {
    await open('Porch', { [ONVIF_PATHS.listenBeat]: beat })
    await listen()
    await settle(5000 * beats - 1)
    expect(view().textContent).toContain(t.state.listening)
    await settle(1)
    expect(view().textContent).toContain(t.interrupted)
    expect(view().textContent).toContain(t.state.stopped)
    expect(page.button(t.listenAgain)).toBeDefined()
    await settle(20_000)
    expect(requests.filter(([path]) => path === ONVIF_PATHS.listenBeat)).toHaveLength(beats)
  })

  it('waits for a camera that takes long to connect, which the server does not listen to yet', async () => {
    let connected: (answer: unknown) => void = () => {}
    let listening = false
    await open('Porch', {
      [ONVIF_PATHS.listen]: async () => new Promise(resolve => (connected = resolve)),
      [ONVIF_PATHS.listenBeat]: () => ({ ok: true, listening }),
    })
    await page.click(page.button(t.chooseEvents)!)
    await settle(11_000)
    expect(view().textContent).toContain(t.connecting)
    listening = true
    connected({ ok: true, state: 'listening', topics: [] })
    await settle(11_000)
    expect(view().textContent).toContain(t.state.listening)
  })
})
