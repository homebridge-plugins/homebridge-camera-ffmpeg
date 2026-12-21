import type { JSX } from 'preact'

import type { OnvifStep } from '../../../../onvif/client.js'
import type { OnvifConnectAnswer, OnvifError } from '../../../protocol.js'
import type { Host } from '../../host.js'
import type { SignedIn, Target } from './OnvifAdd.js'

import { useId, useState } from 'preact/hooks'

import { CLOCK_NOTICE_MS } from '../../../../onvif/client.js'
import { ONVIF_PATHS } from '../../../protocol.js'
import { Field } from '../../editor/rows.js'
import { TRICKY_PASSWORD } from '../../editor/StreamAddress.js'
import { Icon } from '../../icons.js'
import { ask, foundName, newTicket, problemText } from '../../onvifRequests.js'
import { clockOffText, streamText, onvifAddText as t } from '../../strings.js'
import { useMounted } from '../../useMounted.js'

const STEPS: Array<OnvifStep> = ['reached', 'signed-in', 'details', 'streams']

/** Whether the camera's clock is far enough off to say so. */
export function clockNotice(offsetMs: number | undefined): string | undefined {
  return offsetMs !== undefined && Math.abs(offsetMs) > CLOCK_NOTICE_MS ? t.clock(clockOffText(offsetMs)) : undefined
}

/** S09: the user name and password, and the steps of signing in as they happen. */
export function SignInStep({ host, target, signedIn, progress, onStart, onSignedIn, onContinue, onBack }: {
  host: Host
  target: Target
  signedIn: SignedIn | undefined
  progress: ReadonlyArray<OnvifStep>
  onStart: (ticket: string) => void
  /** With whether to go straight on; a camera whose clock is off stays here to say so. */
  onSignedIn: (signedIn: SignedIn, moveOn: boolean) => void
  onContinue: () => void
  onBack: () => void
}): JSX.Element {
  const id = useId()
  const [username, setUsername] = useState(signedIn?.username ?? '')
  const [password, setPassword] = useState(signedIn?.password ?? '')
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<OnvifError>()
  const mounted = useMounted()
  const current = signedIn && signedIn.username === username && signedIn.password === password ? signedIn : undefined
  const notice = current && clockNotice(current.session.clockOffsetMs)

  const signIn = async (): Promise<void> => {
    if (current) {
      onContinue()
      return
    }
    const ticket = newTicket()
    onStart(ticket)
    setRunning(true)
    setFailure(undefined)
    const answer = await ask<Extract<OnvifConnectAnswer, { ok: true }>>(host, ONVIF_PATHS.connect, {
      ticket,
      address: target.address,
      ...(username !== '' && { username, password }),
    })
    if (!mounted.current) {
      return
    }
    setRunning(false)
    if (answer.ok) {
      onSignedIn({ session: answer.session, eventTopics: answer.eventTopics, username, password }, clockNotice(answer.session.clockOffsetMs) === undefined)
    } else {
      setFailure(answer.error)
    }
  }

  const shownSteps = running || current || failure ? STEPS : []
  const reached = current ? STEPS : progress
  return (
    <>
      <div class="cf-onvif-target">
        <Icon name="camera" />
        <span>{`${foundName(target)} \u00B7 ${target.host}`}</span>
      </div>
      <div class="cf-fields">
        <div class="cf-field cf-span-3">
          <label for={`${id}-user`}>{t.username}</label>
          <Field
            value={username}
            format={text => text}
            parse={text => ({ value: text })}
            write={setUsername}
            held={undefined}
            hold={() => {}}
            options={{ id: `${id}-user`, placeholder: t.usernamePlaceholder, autoComplete: 'off' }}
          />
        </div>
        <div class="cf-field cf-span-3">
          <label for={`${id}-password`}>{t.password}</label>
          <Field
            value={password}
            format={text => text}
            parse={text => ({ value: text })}
            write={setPassword}
            held={undefined}
            hold={() => {}}
            options={{ id: `${id}-password`, secret: true, autoComplete: 'new-password', describedBy: failure?.kind === 'auth' ? `${id}-rejected` : undefined }}
          />
          {failure?.kind === 'auth' && <div class="cf-info-line cf-warning-line" id={`${id}-rejected`} role="alert">{t.rejected}</div>}
        </div>
      </div>
      <div class="cf-info-line">
        <Icon name="info" />
        <span>{t.accountHint}</span>
      </div>
      {TRICKY_PASSWORD.test(password) && <div class="cf-info-line cf-warning-line" role="status">{streamText.passwordWarning}</div>}
      {shownSteps.length > 0 && (
        <ul class="cf-onvif-progress" aria-live="polite">
          {shownSteps.map((step) => {
            const done = reached.includes(step)
            const now = running && !done && STEPS.filter(other => !reached.includes(other))[0] === step
            const [doing, did] = t.progress[step]!
            return (
              <li key={step} class={done ? 'cf-onvif-step-done' : now ? 'cf-onvif-step-now' : 'cf-onvif-step-later'}>
                {done ? <Icon name="check" /> : now ? <span class="spinner-border spinner-border-sm" aria-hidden="true" /> : <span class="cf-onvif-step-dot" aria-hidden="true" />}
                <span>{done ? did : `${doing}\u2026`}</span>
              </li>
            )
          })}
        </ul>
      )}
      {failure && failure.kind !== 'auth' && <div class="alert alert-danger cf-alert cf-onvif-alert" role="alert">{problemText(failure, target.host)}</div>}
      {notice && (
        <div class="alert alert-info cf-alert cf-onvif-alert" role="status">{notice}</div>
      )}
      <hr class="cf-divider" />
      <div class="cf-add-actions">
        <button type="button" class="btn btn-control cf-button" onClick={onBack}>{t.back}</button>
        <button type="button" class="btn btn-primary cf-button cf-add-go" disabled={running} onClick={() => void signIn()}>{t.continue}</button>
      </div>
    </>
  )
}
