import type { JSX } from 'preact'

import type { TestToneAnswer, TestToneBody } from '../../protocol.js'
import type { Host } from '../host.js'

import { useRef, useState } from 'preact/hooks'

import { TEST_TONE_PATH } from '../../protocol.js'
import { Icon } from '../icons.js'
import { settingsText, soundTabText as t } from '../strings.js'

type Shown
  = | { state: 'playing' }
    | { state: 'answered', answer: TestToneAnswer }
    | { state: 'no-server' }

export function toneResultText(answer: TestToneAnswer): string {
  return answer.ok ? t.toneSent : t.toneFailed[answer.kind](answer.message, answer.speaker)
}

/**
 * PLAY TEST TONE: a recorded voice through the draft's speaker output, or to the camera's speaker, played by
 * the settings page's server. `body` is what the draft says about talking back.
 */
export function ToneTest({ host, body, disabled, hint = t.testToneHint }: { host: Host, body: TestToneBody, disabled: boolean, hint?: string }): JSX.Element {
  const [shown, setShown] = useState<Shown>()
  const asked = useRef(0)
  const play = (): void => {
    const ask = ++asked.current
    const show = (next: Shown): void => {
      if (ask === asked.current) {
        setShown(next)
      }
    }
    show({ state: 'playing' })
    host.request<TestToneAnswer>(TEST_TONE_PATH, body).then(answer => show({ state: 'answered', answer }), () => show({ state: 'no-server' }))
  }
  const ok = shown?.state === 'answered' && shown.answer.ok
  return (
    <div class="cf-test-action">
      <div class="cf-test-action-row">
        <button type="button" class="btn btn-control cf-button" disabled={disabled || shown?.state === 'playing'} onClick={play}>
          {t.testTone}
        </button>
        <span class="cf-row-hint">{hint}</span>
      </div>
      {shown?.state === 'playing' && <div class="cf-test-result cf-muted" role="status">{t.tonePlaying}</div>}
      {shown && shown.state !== 'playing' && (
        <div class={ok ? 'cf-test-result cf-test-ok' : 'cf-test-result cf-test-failed'} role="status">
          <Icon name={ok ? 'check' : 'error'} />
          <span>{shown.state === 'answered' ? toneResultText(shown.answer) : settingsText.noServer}</span>
        </div>
      )}
    </div>
  )
}
