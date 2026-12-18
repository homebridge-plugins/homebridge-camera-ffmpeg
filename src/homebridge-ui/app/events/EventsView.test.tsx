// @vitest-environment happy-dom
import type { ArrivedEvent } from '../../protocol.js'
import type { Page } from '../editor/harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ONVIF_EVENT, ONVIF_PATHS, TRIGGER_TEST_PATH } from '../../protocol.js'
import { mountPage } from '../editor/harness.test.helper.js'
import { onvifEventsText as t, triggerText } from '../strings.js'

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

function event(topic: string, data: Record<string, string>, at: number, operation: 'Changed' | 'Initialized' = 'Changed'): ArrivedEvent {
  return { topic, operation, source: [{ name: 'VideoSourceConfigurationToken', value: 'VideoSource_1' }], data: Object.entries(data).map(([name, value]) => ({ name, value })), at }
}

describe('the camera\'s own detection', () => {
  let page: Page
  let requests: Array<[string, any]>
  let tickets: Array<string>

  async function open(name: string, answers: Partial<Record<string, (body: any) => unknown>> = {}): Promise<void> {
    requests = []
    tickets = []
    page = await mountPage(CONFIG, (homebridge) => {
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
  })

  it('listens, shows what each event would do, and marks the rule it matched', async () => {
    await open('Porch')
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    expect(requests.find(([path]) => path === ONVIF_PATHS.listen)?.[1]).toMatchObject({ address: ADDRESS, username: 'admin', password: 'Porch-pw', pluginListens: true, anyway: false })
    await send({ t: 'listening' })
    expect(view().textContent).toContain(t.waiting)

    const start = Date.now()
    await send({ t: 'events', events: [
      event(VISITOR, { State: 'true' }, start, 'Initialized'),
      event(CELL, { IsMotion: 'true' }, start + 1000),
      event(VISITOR, { State: 'true' }, start + 2000),
      event(CELL, { IsMotion: 'false' }, start + 9000),
      event(INPUT, { LogicalState: 'true' }, start + 10_000),
    ] })

    expect(rows()).toEqual([
      `Digital input${INPUT} | LogicalState trueVideoSource_1 | ${t.would.none}`,
      `Cell motion detection${CELL} | IsMotion falseVideoSource_1 | ${t.would.timerEnds}`,
      `Doorbell pressed${VISITOR} | State trueVideoSource_1 | ${t.would.doorbell}`,
      `Cell motion detection${CELL} | IsMotion trueVideoSource_1 | ${t.would.motionOn}`,
      `Doorbell pressed${t.initialized}${VISITOR} | State trueVideoSource_1 | ${t.would.repeatedState}`,
    ])
    expect(view().querySelectorAll('tbody tr.cf-event-hit')).toHaveLength(4)
    const rules = [...view().querySelectorAll('.cf-event-rule')].map(rule => rule.textContent)
    expect(rules[0]).toContain('Cell motion detection')
    expect(rules[0]).toContain(t.chosenAutomatically)
    expect(rules.every(rule => !rule!.includes(t.notSeen))).toBe(true)
    // The stop came 8 s after the start: the camera reports when motion stops.
    expect(view().textContent).toContain(t.stopsSeen([8]))
    await page.click(page.button(t.useStops)!)
    expect(onvifOf()).toMatchObject({ motion: { end: 'camera' } })
    expect(rows()[1]).toContain(t.would.motionOff)

    // The digital input as the doorbell button.
    await page.choose(page.field(t.useAsLabel('Digital input')) as unknown as HTMLSelectElement, 'doorbell')
    expect(onvifOf().doorbell).toEqual({ topics: [{ topic: 'Device/Trigger/DigitalInput', item: 'LogicalState' }] })
    expect(rows()[0]).toContain(t.would.doorbell)
    expect(rows()[2]).toContain(t.would.none)
    await page.click(page.button(t.useUsual)!)
    expect(onvifOf().doorbell).toBeUndefined()

    await page.click(page.button(t.done)!)
    expect(requests.at(-1)).toEqual([ONVIF_PATHS.listenStop, { ticket: tickets[0] }])
    expect(page.button(t.chooseEvents)).toBeDefined()
  })

  it('sends a trigger\'s event to HomeKit through the running plugin', async () => {
    requests = []
    tickets = []
    page = await mountPage([{ ...CONFIG[0], porthttp: 8080 }], (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: any) => {
        requests.push([path, body])
        if (path === ONVIF_PATHS.listen) {
          tickets.push(body.ticket)
          return { ok: true, state: 'listening', topics: [CELL.slice(5), VISITOR.slice(5)] }
        }
        return path === TRIGGER_TEST_PATH ? { ok: true, via: 'http', message: body.kind === 'motion' ? 'Motion switched on.' : 'Doorbell switched on.' } : { ok: true }
      })
    })
    await page.open('Porch')
    await page.tab('Motion & Doorbell')
    await page.click(page.button(t.chooseEvents)!)
    await settle()
    const sendButtons = (): Array<HTMLButtonElement> => [...view().querySelectorAll<HTMLButtonElement>('.cf-event-rule button')].filter(button => button.textContent === triggerText.sendToHomeKit)
    expect(sendButtons().length).toBeGreaterThanOrEqual(2)
    await page.click(sendButtons()[0])
    await settle()
    expect(requests.filter(([path]) => path === TRIGGER_TEST_PATH)).toEqual([[TRIGGER_TEST_PATH, { name: 'Porch', kind: 'motion' }]])
    expect(view().querySelector('.cf-test-result')?.textContent).toBe(triggerText.sentHttp('Motion switched on.'))
    await page.click(sendButtons().at(-1)!)
    await settle()
    expect(requests.filter(([path]) => path === TRIGGER_TEST_PATH).at(-1)).toEqual([TRIGGER_TEST_PATH, { name: 'Porch', kind: 'doorbell' }])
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

  it('holds events while paused, keeps the page\'s heartbeat, and stops when the camera refuses the password', async () => {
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
    await page.click(page.button(t.pause)!)
    await send({ t: 'events', events: [event(CELL, { IsMotion: 'true' }, Date.now())] })
    expect(view().textContent).toContain(t.pausedCount(1))
    expect(rows()).toEqual([])
    await page.click(page.button(t.resume)!)
    expect(rows()).toHaveLength(1)
    await settle(5000)
    expect(requests.filter(([path]) => path === ONVIF_PATHS.listenBeat)).toHaveLength(1)
  })
})
