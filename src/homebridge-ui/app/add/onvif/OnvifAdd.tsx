import type { JSX } from 'preact'

import type { DiscoveredDevice, OnvifSession, OnvifStep } from '../../../../onvif/client.js'
import type { OnvifAnswer, OnvifError, OnvifEvent } from '../../../protocol.js'
import type { Host } from '../../host.js'
import type { PlayerOptions } from '../../player/client.js'
import type { Store } from '../../store.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { ONVIF_EVENT, ONVIF_PATHS } from '../../../protocol.js'
import { Icon } from '../../icons.js'
import { addText, onvifAddText as t } from '../../strings.js'
import { CheckStep } from './CheckStep.js'
import { FindStep } from './FindStep.js'
import { SignInStep } from './SignInStep.js'
import { StreamsStep } from './StreamsStep.js'

/** A camera to sign in to: one the search found, or a typed address that answered. */
export interface Target {
  address: string
  host: string
  id?: string
  name?: string
  hardware?: string
}

export interface SignedIn {
  session: OnvifSession
  eventTopics: Array<string>
  username: string
  password: string
}

export interface Streams {
  main: string
  small?: string
  /** The camera's snapshot address is wanted. */
  snapshot: boolean
}

/** The stream and snapshot addresses the camera gave, at the host it answered at. */
export interface Addresses {
  main: { uri: string, given?: string }
  small?: { uri: string, given?: string }
  snapshot?: string
}

export interface Search {
  devices: Array<DiscoveredDevice>
  running: boolean
  done: boolean
  problem?: string
}

const STEPS = ['find', 'signin', 'streams', 'check'] as const
type Step = typeof STEPS[number]

/** A name for this page's requests, so that their events find them. */
export function newTicket(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Asks the page's server; a server that is not running answers as a failure. */
export async function ask<T>(host: Host, path: string, body: unknown): Promise<OnvifAnswer<T>> {
  try {
    const answer = await host.request<OnvifAnswer<T>>(path, body)
    return typeof answer === 'object' && answer !== null && 'ok' in answer ? answer : { ok: false, error: { kind: 'unknown', message: t.noServer } }
  } catch {
    return { ok: false, error: { kind: 'unknown', message: t.noServer } }
  }
}

/** What went wrong, in the page's words where it has them. */
export function problemText(error: OnvifError, host: string): string {
  switch (error.kind) {
    case 'auth':
      return t.rejected
    case 'timeout':
    case 'unreachable':
      return t.noAnswer(host)
    case 'not-onvif':
      return t.notOnvif
    case 'no-video':
      return t.noVideo
    default:
      return error.message
  }
}

/** How a camera the search found is named: its scope name and hardware, as the camera gives them. */
export function foundName(device: { name?: string, hardware?: string }): string {
  const name = device.name?.trim() ?? ''
  const hardware = device.hardware?.trim() ?? ''
  if (!name) {
    return hardware || t.unnamed
  }
  return hardware && !name.toLowerCase().includes(hardware.toLowerCase()) ? `${name} ${hardware}` : name
}

function Stepper({ step }: { step: Step }): JSX.Element {
  const at = STEPS.indexOf(step)
  return (
    <ol class="cf-stepper" aria-label={t.stepsLabel}>
      {t.steps.map((label, place) => (
        <li key={label} class={place < at ? 'cf-step-done' : place === at ? 'cf-step-now' : undefined} aria-current={place === at ? 'step' : undefined}>
          <span class="cf-step-mark">{place < at ? <Icon name="check" size={14} strokeWidth={3} /> : place + 1}</span>
          <span class="cf-step-label">{label}</span>
        </li>
      ))}
    </ol>
  )
}

/**
 * Adding a camera through ONVIF: find it, sign in, choose its streams, then check and name it. The
 * camera goes into the draft only with ADD CAMERA, as with the manual route.
 */
export function OnvifAdd({ store, host, playerOptions, onBack, onAdded }: {
  store: Store
  host: Host
  playerOptions?: PlayerOptions
  onBack: () => void
  onAdded: (index: number) => void
}): JSX.Element {
  const [step, setStep] = useState<Step>('find')
  const [search, setSearch] = useState<Search>({ devices: [], running: false, done: false })
  const [target, setTarget] = useState<Target>()
  const [signedIn, setSignedIn] = useState<SignedIn>()
  const [streams, setStreams] = useState<Streams>()
  const [addresses, setAddresses] = useState<Addresses>()
  const [progress, setProgress] = useState<Array<OnvifStep>>([])
  const searchTicket = useRef<string | undefined>(undefined)
  const connectTicket = useRef<string | undefined>(undefined)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => host.onEvent(ONVIF_EVENT, (data) => {
    const event = data as OnvifEvent | undefined
    if (typeof event !== 'object' || event === null) {
      return
    }
    if (event.t === 'found' && event.ticket === searchTicket.current) {
      setSearch(current => current.devices.some(device => device.id === event.device.id) ? current : { ...current, devices: [...current.devices, event.device] })
    } else if (event.t === 'step' && event.ticket === connectTicket.current) {
      setProgress(current => current.includes(event.step) ? current : [...current, event.step])
    }
  }), [host])

  // A search left running ends with the page.
  useEffect(() => () => {
    if (searchTicket.current) {
      void host.request(ONVIF_PATHS.stopSearch).catch(() => {})
    }
  }, [host])

  useEffect(() => {
    heading.current?.focus()
  }, [step])

  const go = (next: Step): void => setStep(next)

  return (
    <>
      <button type="button" class="cf-link cf-back" onClick={onBack}>
        <span class="cf-flip"><Icon name="chevronRight" /></span>
        {addText.otherWays}
      </button>
      <h5 class="cf-title" ref={heading} tabIndex={-1}>{addText.title}</h5>
      <Stepper step={step} />
      {step === 'find' && (
        <FindStep
          store={store}
          host={host}
          search={search}
          setSearch={setSearch}
          ticket={searchTicket}
          onTarget={(chosen) => {
            setTarget(chosen)
            if (chosen.address !== target?.address) {
              setSignedIn(undefined)
              setStreams(undefined)
              setProgress([])
            }
            go('signin')
          }}
        />
      )}
      {step === 'signin' && target && (
        <SignInStep
          host={host}
          target={target}
          signedIn={signedIn}
          progress={progress}
          onStart={(ticket) => {
            connectTicket.current = ticket
            setProgress([])
            setSignedIn(undefined)
          }}
          onSignedIn={(next, moveOn) => {
            if (next.session.profiles.map(profile => profile.token).join() !== signedIn?.session.profiles.map(profile => profile.token).join()) {
              setStreams(undefined)
            }
            setSignedIn(next)
            if (moveOn) {
              go('streams')
            }
          }}
          onContinue={() => go('streams')}
          onBack={() => {
            connectTicket.current = undefined
            go('find')
          }}
        />
      )}
      {step === 'streams' && target && signedIn && (
        <StreamsStep
          host={host}
          target={target}
          signedIn={signedIn}
          streams={streams}
          onBack={() => go('signin')}
          onStreams={(chosen, read) => {
            setStreams(chosen)
            setAddresses(read)
            go('check')
          }}
        />
      )}
      {step === 'check' && target && signedIn && streams && addresses && (
        <CheckStep
          store={store}
          host={host}
          playerOptions={playerOptions}
          target={target}
          signedIn={signedIn}
          streams={streams}
          addresses={addresses}
          onBack={() => go('streams')}
          onAdded={onAdded}
        />
      )}
    </>
  )
}
