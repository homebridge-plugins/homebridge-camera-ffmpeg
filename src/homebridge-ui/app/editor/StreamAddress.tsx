import type { JSX } from 'preact'

import type { UrlPart } from '../../../config/controls.js'
import type { UrlSource } from '../../../config/sourceParser.js'
import type { Held, Parsed } from './rows.js'

import { useEffect, useId, useRef, useState } from 'preact/hooks'

import { isRtsp, partOf, PROTOCOLS, sameAddress, withPart, withScheme } from '../../../config/controls.js'
import { hidePasswords } from '../../../config/secrets.js'
import { parseSource, serializeSource, transportOf, withTransport } from '../../../config/sourceParser.js'
import { splitArgs } from '../../../ffmpeg/splitArgs.js'
import { Icon } from '../icons.js'
import { useQuestionFocus } from '../questionFocus.js'
import { streamText } from '../strings.js'
import { Field, Segmented } from './rows.js'

export type AddressMode = 'guided' | 'paste' | 'raw'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'

/** Why FFmpeg options cannot be shown as fields, and what that means, in words; undefined when they can. */
function keptNote(text: string | undefined): string | undefined {
  const parsed = parseSource(text)
  if (parsed.fields) {
    return parsed.fields.kind === 'device' ? streamText.keptAs(streamText.keptReasons.device) : undefined
  }
  const { kept } = parsed
  if (kept.code === 'noInput') {
    return streamText.keptNoInput
  }
  return streamText.keptAs(kept.code === 'unknownOption' ? streamText.keptReasons.unknownOption(kept.option) : streamText.keptReasons[kept.code])
}
const SPACE = /\s/
export const TRICKY_PASSWORD = /[@/:?#%]/

/** A blank address for a new camera: RTSP over TCP. */
export function blankAddress(): UrlSource {
  return { kind: 'url', scheme: 'rtsp', host: '', rest: '', inputOptions: [['-rtsp_transport', 'tcp']], optionsAfterInput: [] }
}

/** The address in FFmpeg options as fields, when it is one the page can show so. */
export function asAddress(text: string | undefined): UrlSource | undefined {
  const { fields } = parseSource(text)
  return fields?.kind === 'url' ? fields : undefined
}

/** The label of a part of an address, or of the text of FFmpeg options. */
export function partLabel(part: string): string {
  const labels: Record<string, string> = { scheme: streamText.protocol, host: streamText.host, port: streamText.port, rest: streamText.path, username: streamText.username, password: streamText.password }
  return labels[part] ?? streamText.rawLabel
}

/** Whether text in a part of an address can go into it, and what the address then is. */
export function checkPart(fields: UrlSource, part: UrlPart, text: string): Parsed<UrlSource> {
  if (part === 'host' && text === '') {
    return { problem: streamText.hostMissing }
  }
  if (SPACE.test(text)) {
    return { problem: streamText.noSpaces(partLabel(part)) }
  }
  if (part === 'port' && text !== '' && !(/^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535)) {
    return { problem: streamText.portRange }
  }
  const next = withPart(fields, part, text)
  const back = asAddress(serializeSource(next))
  return back && sameAddress(back, next) ? { value: next } : { problem: streamText.notHeld }
}

/** Text a part of an address holds back; the host's holds the rest of an address that has no host yet. */
export interface HeldPart extends Held {
  address?: UrlSource
}

const GUIDED_PARTS: Array<{ part: UrlPart, span: string, secret?: boolean, numeric?: boolean }> = [
  { part: 'host', span: 'cf-span-3' },
  { part: 'port', span: 'cf-span-1-phone', numeric: true },
  { part: 'rest', span: 'cf-span-6' },
  { part: 'username', span: 'cf-span-3' },
  { part: 'password', span: 'cf-span-3', secret: true },
]

/**
 * A stream address: Guided fields (protocol, host, port, path, user name, password and, for RTSP,
 * how to connect), a URL to paste, or FFmpeg options as text. What FFmpeg will read shows under
 * the fields, with the password hidden.
 */
export function StreamAddress({ value, loaded, template, modes, held, hold, onAddress, onText, label }: {
  value: string | undefined
  /** The address as loaded, for a change of protocol; null for a new camera. */
  loaded: UrlSource | undefined | null
  /** The fields a new address starts from. */
  template: UrlSource
  modes: ReadonlyArray<AddressMode>
  held: (part: string) => HeldPart | undefined
  hold: (part: string, held: HeldPart | undefined) => void
  onAddress: (fields: UrlSource) => void
  onText: (text: string | undefined) => void
  /** The address's name, for the list of problems. */
  label: string
}): JSX.Element {
  // A new address goes nowhere until it has a host. Until then its fields are kept with the host's
  // problem, so they stay as long as that does; when starting over, so do the FFmpeg options.
  const unfinished = held('host')?.address
  const [confirming, setConfirming] = useState(false)
  const fields = value && !unfinished ? asAddress(value) : undefined
  const guidedPossible = !value || unfinished !== undefined || fields !== undefined
  const [mode, setMode] = useState<AddressMode>(guidedPossible ? 'guided' : 'raw')
  const { opener: startOver, safe: confirmCancel } = useQuestionFocus(confirming)
  const forgetFields = (): void => GUIDED_PARTS.forEach(({ part }) => hold(part, undefined))
  const holdAddress = (address: UrlSource): void => hold('host', { text: '', problem: streamText.hostMissing, address })
  // The fields of a new address while they do not show, when nothing else is there to come back to.
  const aside = useRef<UrlSource | undefined>(undefined)
  const chooseMode = (next: AddressMode): void => {
    if (mode === 'guided') {
      aside.current = value ? undefined : unfinished
      forgetFields()
    } else if (next === 'guided' && !value && aside.current) {
      holdAddress(aside.current)
    }
    setMode(next)
  }
  const [pasteProblem, setPasteProblem] = useState<string>()
  const id = useId()
  // Text written elsewhere, such as on the Advanced tab, that fields cannot show.
  useEffect(() => {
    if (mode !== 'raw' && !guidedPossible) {
      setMode('raw')
    }
  }, [guidedPossible])
  const current = unfinished ?? fields ?? template

  const write = (next: UrlSource): void => {
    if (next.host === '') {
      holdAddress(next)
      return
    }
    onAddress(next)
  }

  let body: JSX.Element
  if (mode === 'raw') {
    const note = value && !guidedPossible ? keptNote(value) : undefined
    body = (
      <>
        {note && (
          <div class="cf-kept" role="note">
            <Icon name="info" />
            <span>{note}</span>
          </div>
        )}
        <Field
          value={value ?? ''}
          format={text => text}
          parse={text => ({ value: text })}
          write={(text) => {
            forgetFields()
            onText(text === '' ? undefined : text)
          }}
          held={held('raw')}
          hold={entry => hold('raw', entry)}
          options={{ multiline: true, mono: true, placeholder: streamText.rawPlaceholder, mask: text => hidePasswords(text, MASK), label: streamText.rawLabel }}
        />
        {note && !confirming && (
          <button type="button" class="cf-link cf-start-over" ref={startOver} onClick={() => setConfirming(true)}>{streamText.startOver}</button>
        )}
        {confirming && (
          <div class="alert alert-warning cf-alert cf-confirm" role="group" aria-label={streamText.confirmStartOver}>
            <div class="cf-confirm-text">
              <div class="cf-confirm-title">{streamText.confirmStartOver}</div>
              <div>{streamText.confirmStartOverHint}</div>
            </div>
            <div class="cf-confirm-buttons">
              <button type="button" class="btn btn-control cf-button" ref={confirmCancel} onClick={() => setConfirming(false)}>{streamText.cancel}</button>
              <button
                type="button"
                class="btn btn-primary cf-button"
                onClick={() => {
                  setConfirming(false)
                  setMode('guided')
                  holdAddress(template)
                }}
              >
                {streamText.startOver}
              </button>
            </div>
          </div>
        )}
      </>
    )
  } else if (mode === 'paste') {
    body = (
      <>
        <input
          class={`form-control cf-mono${pasteProblem ? ' is-invalid' : ''}`}
          aria-label={streamText.pasteLabel}
          placeholder={streamText.pastePlaceholder}
          spellcheck={false}
          autoComplete="off"
          onChange={(event) => {
            const pasted = asAddress(`-i ${event.currentTarget.value.trim()}`)
            if (!pasted) {
              setPasteProblem(streamText.pasteNotRead)
              return
            }
            setPasteProblem(undefined)
            forgetFields()
            write(isRtsp(pasted.scheme) ? withTransport(pasted, transportOf(aside.current ?? current) ?? 'tcp') : pasted)
            setMode('guided')
          }}
        />
        {pasteProblem && <div class="invalid-feedback cf-field-problem">{pasteProblem}</div>}
      </>
    )
  } else {
    const scheme = current.scheme
    const transport = transportOf(current) ?? 'auto'
    const protocols = Object.keys(PROTOCOLS).includes(scheme) ? Object.keys(PROTOCOLS) : [scheme, ...Object.keys(PROTOCOLS)]
    const transports = ['tcp', 'udp', 'http', 'auto'].includes(transport) ? ['tcp', 'udp', 'http', 'auto'] : [transport, 'tcp', 'udp', 'http', 'auto']
    const password = held('password')?.text ?? partOf(current, 'password')
    body = (
      <>
        <div class="cf-fields">
          <div class="cf-field cf-span-2 cf-span-1-phone">
            <label for={`${id}-scheme`}>{streamText.protocol}</label>
            <select id={`${id}-scheme`} class="form-select" value={scheme} onChange={event => write(withScheme(current, event.currentTarget.value, loaded))}>
              {protocols.map(protocol => <option key={protocol} value={protocol}>{protocol.toUpperCase()}</option>)}
            </select>
          </div>
          {GUIDED_PARTS.map(({ part, span, secret, numeric }) => {
            const name = partLabel(part)
            return (
              <div class={`cf-field ${span}`} key={part}>
                <label for={`${id}-${part}`}>{name}</label>
                <Field
                  value={partOf(current, part)}
                  format={text => text}
                  parse={text => checkPart(current, part, text)}
                  write={write}
                  held={held(part)}
                  hold={entry => hold(part, entry && part === 'host' && unfinished ? { ...entry, address: unfinished } : entry)}
                  options={{ id: `${id}-${part}`, secret, numeric, placeholder: part === 'port' ? PROTOCOLS[scheme.toLowerCase()] : undefined, autoComplete: secret ? 'new-password' : 'off', label: streamText.partLabel(label, name) }}
                />
              </div>
            )
          })}
          {isRtsp(scheme) && (
            <div class="cf-field cf-span-3">
              <label for={`${id}-transport`}>{streamText.connectOver}</label>
              <select
                id={`${id}-transport`}
                class="form-select"
                value={transport}
                onChange={event => write(withTransport(current, event.currentTarget.value === 'auto' ? undefined : event.currentTarget.value))}
              >
                {transports.map(option => <option key={option} value={option}>{streamText.transports[option] ?? streamText.otherTransport(option)}</option>)}
              </select>
            </div>
          )}
        </div>
        {TRICKY_PASSWORD.test(password) && <div class="cf-info-line cf-warning-line" role="status">{streamText.passwordWarning}</div>}
      </>
    )
  }

  // Only what is in the config: a template's address is nowhere yet.
  const shown = mode === 'raw' || unfinished ? undefined : value
  return (
    <div class="cf-address">
      <Segmented
        label={streamText.modeLabel}
        options={modes.map(option => ({ value: option, label: streamText.modes[option], disabled: option !== 'raw' && !guidedPossible }))}
        value={mode}
        onChange={chooseMode}
      />
      {body}
      {mode === 'raw' && value && !splitArgs(value).includes('-i') && <div class="cf-info-line cf-warning-line" role="status">{streamText.noInput}</div>}
      {shown && (
        <div class="cf-info-line">
          <span>{streamText.result}</span>
          <code class="cf-mono cf-result">{hidePasswords(shown, MASK)}</code>
        </div>
      )}
    </div>
  )
}
