import type { JSX } from 'preact'

import type { DiscoveredDevice } from '../../../../onvif/client.js'
import type { OnvifCheckAnswer, OnvifSearchAnswer } from '../../../protocol.js'
import type { Held } from '../../editor/rows.js'
import type { Host } from '../../host.js'
import type { Store } from '../../store.js'
import type { Search, Target } from './OnvifAdd.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { cameraList } from '../../../../config/patch.js'
import { isAdded } from '../../../../onvif/streams.js'
import { ONVIF_PATHS } from '../../../protocol.js'
import { Field, wholeNumber } from '../../editor/rows.js'
import { Icon } from '../../icons.js'
import { ask, foundName, newTicket, problemText } from '../../onvifRequests.js'
import { onvifAddText as t } from '../../strings.js'
import { useMounted } from '../../useMounted.js'

// A host name or address as typed: no scheme, path or spaces.
const HOST = /^(?:[\w.-]+|\[[\da-f:.]+\])$/i

/** The address check below the results: for a camera the search does not reach. */
function NotListed({ host, primary, onTarget }: { host: Host, primary: boolean, onTarget: (target: Target) => void }): JSX.Element {
  const id = useId()
  const [name, setName] = useState('')
  const [port, setPort] = useState<number>()
  const [held, setHeld] = useState<Held>()
  const [checking, setChecking] = useState(false)
  const [problem, setProblem] = useState<string>()
  const mounted = useMounted()
  const typed = name.trim()
  const check = async (): Promise<void> => {
    if (!HOST.test(typed) || held) {
      setProblem(t.hostWrong)
      return
    }
    setChecking(true)
    setProblem(undefined)
    const answer = await ask<Extract<OnvifCheckAnswer, { ok: true }>>(host, ONVIF_PATHS.check, { host: typed, ...(port !== undefined && { port }) })
    if (!mounted.current) {
      return
    }
    setChecking(false)
    if (answer.ok) {
      onTarget({ address: answer.address, host: typed })
    } else {
      setProblem(problemText(answer.error, port === undefined ? typed : `${typed}:${port}`))
    }
  }
  return (
    <section class="cf-onvif-typed" aria-labelledby={`${id}-title`}>
      <h6 class="cf-group-title" id={`${id}-title`}>{t.notListed}</h6>
      <div class="cf-onvif-typed-row">
        <div class="cf-field cf-onvif-host">
          <label for={`${id}-host`}>{t.host}</label>
          <Field
            value={name}
            format={text => text}
            parse={text => ({ value: text })}
            write={setName}
            held={undefined}
            hold={() => {}}
            options={{ id: `${id}-host`, placeholder: t.hostPlaceholder }}
          />
        </div>
        <div class="cf-field cf-onvif-port">
          <label for={`${id}-port`}>{t.port}</label>
          <Field
            value={port}
            format={value => value === undefined ? '' : String(value)}
            parse={text => wholeNumber(text, 1, 65535, t.portRange)}
            write={setPort}
            held={held}
            hold={setHeld}
            options={{ id: `${id}-port`, numeric: true, placeholder: t.portPlaceholder }}
          />
        </div>
        <button type="button" class={`btn ${primary ? 'btn-primary' : 'btn-control'} cf-button`} disabled={checking || typed === ''} onClick={() => void check()}>
          {checking ? t.checking : t.checkAddress}
        </button>
      </div>
      {problem && <div class="cf-info-line cf-warning-line" role="alert">{problem}</div>}
    </section>
  )
}

/** S07 and S08: the cameras that answer a network search, and a way in for those that do not. */
export function FindStep({ store, host, search, setSearch, ticket, onTarget }: {
  store: Store
  host: Host
  search: Search
  setSearch: (update: (current: Search) => Search) => void
  ticket: { current: string | undefined }
  onTarget: (target: Target) => void
}): JSX.Element {
  const cameras = cameraList(store.draft.value)
  const start = async (): Promise<void> => {
    const mine = newTicket()
    ticket.current = mine
    setSearch(() => ({ devices: [], running: true, done: false }))
    const answer = await ask<Extract<OnvifSearchAnswer, { ok: true }>>(host, ONVIF_PATHS.search, { ticket: mine })
    if (ticket.current !== mine) {
      return
    }
    ticket.current = undefined
    setSearch(current => answer.ok
      ? { devices: [...current.devices, ...answer.devices.filter(device => !current.devices.some(shown => shown.id === device.id))], running: false, done: true }
      : { ...current, running: false, done: true, problem: answer.error.message })
  }
  const stop = (): void => {
    void host.request(ONVIF_PATHS.stopSearch).catch(() => {})
  }
  const choose = (device: DiscoveredDevice): void => {
    if (search.running) {
      stop()
    }
    onTarget({ address: device.address, host: device.host, id: device.id, name: device.name, hardware: device.hardware })
  }
  useEffect(() => {
    if (!search.running && !search.done) {
      void start()
    }
  }, [])

  const none = search.done && search.devices.length === 0
  return (
    <>
      {search.running && (
        <div class="cf-onvif-status" role="status">
          <div class="spinner-border spinner-border-sm" aria-hidden="true" />
          <span>{t.searching}</span>
          <button type="button" class="btn btn-control cf-button cf-onvif-status-go" onClick={stop}>{t.stop}</button>
        </div>
      )}
      {search.done && !none && (
        <div class="cf-onvif-status" role="status">
          <span>{search.problem ?? t.foundCount(search.devices.length)}</span>
          <button type="button" class="btn btn-control cf-button cf-onvif-status-go" onClick={() => void start()}>{t.searchAgain}</button>
        </div>
      )}
      {search.devices.length > 0 && (
        <ul class="cf-onvif-found">
          {search.devices.map(device => (
            <li key={device.id}>
              <button type="button" class="cf-onvif-device" onClick={() => choose(device)}>
                <span class="cf-onvif-device-text">
                  <span class="cf-onvif-device-name">
                    {foundName(device)}
                    {isAdded(cameras, device) && <span class="cf-tag">{t.alreadyAdded}</span>}
                  </span>
                  <span>{device.host}</span>
                  <span class="cf-row-hint cf-mono">{device.address}</span>
                </span>
                <Icon name="chevronRight" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {none && (
        <div class="cf-onvif-none" role="status">
          <div class="cf-group-title">{search.problem ?? t.noneTitle}</div>
          <ul>
            {t.noneReasons.map(reason => <li key={reason}>{reason}</li>)}
            {host.runningInDocker() && <li>{t.docker}</li>}
          </ul>
          <button type="button" class="btn btn-control cf-button" onClick={() => void start()}>{t.searchAgain}</button>
        </div>
      )}
      <NotListed host={host} primary={none} onTarget={onTarget} />
    </>
  )
}
