/**
 * The parts the editor's tabs are made of: a setting row (label and one line of help on the left,
 * the control on the right, stacked on a phone), switches, choice cards, segmented choices and
 * text fields that hold back what cannot go into the config.
 */
import type { ComponentChildren, JSX } from 'preact'

import type { Store } from '../store.js'
import type { TabId } from '../strings.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { Icon } from '../icons.js'
import { pendingKey } from '../store.js'
import { editorText, fieldText } from '../strings.js'

export function SettingRow({ label, hint, htmlFor, children, wide = false }: {
  label: ComponentChildren
  hint?: ComponentChildren
  /** The id of the control the label names; without it the label names the group. */
  htmlFor?: string
  children?: ComponentChildren
  /** The control takes the whole width, under the label. */
  wide?: boolean
}): JSX.Element {
  return (
    <div class={`cf-row${wide ? ' cf-row-wide' : ''}`}>
      <div class="cf-row-label">
        {htmlFor ? <label for={htmlFor}>{label}</label> : <div>{label}</div>}
        {hint && <div class="cf-row-hint">{hint}</div>}
      </div>
      {children !== undefined && <div class="cf-row-control">{children}</div>}
    </div>
  )
}

/** A setting that is on or off: its label and help on the left, the switch on the right. */
export function SwitchRow({ label, hint, checked, onChange, disabled = false, badge, children }: {
  label: ComponentChildren
  hint?: ComponentChildren
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  /** A word beside the label, such as Experimental. */
  badge?: string
  /** What shows under the row while the switch is on. */
  children?: ComponentChildren
}): JSX.Element {
  const id = useId()
  return (
    <div class="cf-switch-row">
      <div class="cf-row cf-row-switch">
        <div class="cf-row-label">
          <label for={id}>
            {label}
            {badge && <span class="cf-tag">{badge}</span>}
          </label>
          {hint && <div class="cf-row-hint">{hint}</div>}
        </div>
        <div class="form-check form-switch cf-switch">
          <input class="form-check-input" type="checkbox" role="switch" id={id} checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
        </div>
      </div>
      {checked && children}
    </div>
  )
}

/**
 * One thing a feature needs, in a list of them: met, missing, or not something the page can see.
 * A missing one says what to do; any of them can say more.
 */
export function Need({ met, label, hint, missing, states, children }: {
  met: boolean | undefined
  label: ComponentChildren
  /** Said under the label, unless the need is missing and says what to do. */
  hint?: ComponentChildren
  missing?: ComponentChildren
  /** The words a screen reader adds for each state. */
  states: { met: string, notMet: string, unknown: string }
  /** More under the label, such as a list of the parts checked. */
  children?: ComponentChildren
}): JSX.Element {
  const icon = met === undefined ? 'info' : met ? 'check' : 'warning'
  const state = met === undefined ? states.unknown : met ? states.met : states.notMet
  const note = met === false && missing ? missing : hint
  return (
    <li class={`cf-need${met === false ? ' cf-need-missing' : ''}${met ? ' cf-need-met' : ''}`}>
      <Icon name={icon} />
      <span class="cf-need-text">
        {label}
        <span class="visually-hidden">{`: ${state}`}</span>
        {note && <span class="cf-row-hint">{note}</span>}
        {children}
      </span>
    </li>
  )
}

/** Where a setting that another one needs is made: a tab of the camera, or Plugin Settings. */
export type Place = TabId | 'settings'

/** A button to the setting that is missing. */
export function GoTo({ place, onGo }: { place: Place, onGo: (place: Place) => void }): JSX.Element {
  return (
    <button type="button" class="btn btn-control cf-button cf-small-button cf-goto" onClick={() => onGo(place)}>
      {place === 'settings' ? editorText.openSettings : editorText.openTab(editorText.tabs[place])}
    </button>
  )
}

/** One of a few choices, as a card the whole of which can be clicked. */
export function ChoiceCard({ name, checked, disabled = false, title, hint, badge, onSelect, children }: {
  name: string
  checked: boolean
  disabled?: boolean
  title: ComponentChildren
  hint?: ComponentChildren
  badge?: string
  onSelect: () => void
  /** Shown in the card while it is chosen. */
  children?: ComponentChildren
}): JSX.Element {
  const id = useId()
  return (
    <div class={`cf-choice${checked ? ' cf-choice-checked' : ''}${disabled ? ' cf-choice-disabled' : ''}`}>
      <label class="cf-choice-label" for={id}>
        <input class="form-check-input" type="radio" name={name} id={id} checked={checked} disabled={disabled} onChange={onSelect} />
        <span class="cf-choice-text">
          <span class="cf-choice-title">
            {title}
            {badge && <span class="cf-tag cf-tag-good">{badge}</span>}
          </span>
          {hint && <span class="cf-row-hint">{hint}</span>}
        </span>
      </label>
      {checked && children && <div class="cf-choice-body">{children}</div>}
    </div>
  )
}

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
}

/** Two or three choices side by side. */
export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string
  options: ReadonlyArray<SegmentedOption<T>>
  value: T
  onChange: (value: T) => void
}): JSX.Element {
  const name = useId()
  return (
    <div class="btn-group cf-segmented" role="radiogroup" aria-label={label}>
      {options.map(option => (
        <label key={option.value} class={`btn ${value === option.value ? 'btn-primary' : 'btn-control'}${option.disabled ? ' disabled' : ''}`}>
          <input
            type="radio"
            class="cf-hidden"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={option.disabled}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </div>
  )
}

/** A part of a tab that stays closed until the user opens it. */
export function Collapsible({ title, children, open: initiallyOpen = false, held = false, state }: {
  title: ComponentChildren
  children: ComponentChildren
  open?: boolean
  /** A field in it has to be put right, so it stays open. */
  held?: boolean
  /** Whether what it holds is in use, shown at its end while it is closed and open. */
  state?: { on: boolean, label: string }
}): JSX.Element {
  const [opened, setOpened] = useState(initiallyOpen || held)
  const open = opened || held
  return (
    <section class="cf-collapse">
      <div class="cf-collapse-head">
        <button type="button" class="cf-collapse-toggle" aria-expanded={open} onClick={() => setOpened(!open)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} />
          {title}
        </button>
        {state && <span class={`cf-tag cf-collapse-state${state.on ? ' cf-tag-on' : ''}`}>{state.label}</span>}
      </div>
      {open && <div class="cf-collapse-body">{children}</div>}
    </section>
  )
}

/** What a field makes of its text: a value for the config, or what is wrong with it. */
export type Parsed<T> = { value: T, problem?: undefined } | { value?: undefined, problem: string }

/** Text a field holds back, with what is wrong with it. */
export interface Held {
  text: string
  problem: string
}

export interface FieldOptions {
  id?: string
  /** Shown as dots, like a password, with a button to show it. */
  secret?: boolean
  /** Asks a phone for its number keys. */
  numeric?: boolean
  placeholder?: string
  disabled?: boolean
  mono?: boolean
  /** For a short number. */
  short?: boolean
  multiline?: boolean
  /** What the field shows while it does not have the focus, such as the text with its passwords hidden. */
  mask?: (text: string) => string
  describedBy?: string
  autoComplete?: string
  label?: string
}

/**
 * A text field. While the user types, the field keeps the text; what makes sense goes on at once,
 * and what does not is held back with its problem.
 */
export function Field<T, W = T>({ value, format, parse, write, held, hold, options = {} }: {
  value: T
  format: (value: T) => string
  /** What the text means, as what `write` takes. */
  parse: (text: string) => Parsed<W>
  write: (value: W) => void
  held: Held | undefined
  hold: (held: Held | undefined) => void
  options?: FieldOptions
}): JSX.Element {
  const shown = held?.text ?? format(value)
  const [text, setText] = useState(shown)
  const [focused, setFocused] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const problemId = useId()
  // The field follows the draft, except while the user types in it.
  useEffect(() => {
    if (!focused) {
      setText(shown)
    }
  }, [shown, focused])

  const onInput = (next: string): void => {
    setText(next)
    const parsed = parse(next)
    if (parsed.problem !== undefined) {
      hold({ text: next, problem: parsed.problem })
    } else {
      hold(undefined)
      write(parsed.value)
    }
  }
  const props = {
    'id': options.id,
    'class': `form-control${options.mono ? ' cf-mono' : ''}${options.short ? ' cf-short' : ''}${held ? ' is-invalid' : ''}`,
    'value': focused || !options.mask ? text : options.mask(text),
    'placeholder': options.placeholder,
    'disabled': options.disabled,
    'spellcheck': false,
    // Browsers ignore "off" on a password field and fill in the password they keep for the
    // Homebridge UI, which the page would then save as a camera's or a broker's.
    'autoComplete': options.autoComplete ?? (options.secret ? 'new-password' : 'off'),
    'aria-label': options.label,
    'aria-invalid': held ? true : undefined,
    'aria-describedby': [held ? problemId : undefined, options.describedBy].filter(Boolean).join(' ') || undefined,
    'onFocus': () => setFocused(true),
    'onBlur': () => setFocused(false),
  }
  let input: JSX.Element
  if (options.multiline) {
    input = <textarea {...props} rows={3} onInput={event => onInput(event.currentTarget.value)} />
  } else if (options.secret) {
    input = (
      <div class="cf-secret">
        {revealed
          ? <input {...props} type="text" onInput={event => onInput(event.currentTarget.value)} />
          : <input {...props} type="password" onInput={event => onInput(event.currentTarget.value)} />}
        <button type="button" class="cf-icon-button cf-secret-toggle" aria-label={revealed ? fieldText.hide : fieldText.show} aria-pressed={revealed} onClick={() => setRevealed(!revealed)}>
          <Icon name={revealed ? 'eyeOff' : 'eye'} />
        </button>
      </div>
    )
  } else {
    input = <input {...props} type="text" inputMode={options.numeric ? 'decimal' : undefined} onInput={event => onInput(event.currentTarget.value)} />
  }
  return (
    <>
      {input}
      {held && <div class="invalid-feedback cf-field-problem" id={problemId}>{held.problem}</div>}
    </>
  )
}

/** Whether one of a camera's fields holds text back, so that it has to show. */
export function isHeld(store: Store, index: number, ...fields: ReadonlyArray<string>): boolean {
  return fields.some(field => store.pending.value.has(pendingKey(index, field)))
}

/**
 * Lets go of what fields hold back, when another choice takes them away: nothing would show what
 * keeps SAVE off. A name that ends in a dot is every field under it.
 */
export function letGo(store: Store, index: number, ...fields: ReadonlyArray<string>): void {
  for (const key of store.pending.value.keys()) {
    const field = key.slice(key.indexOf('/') + 1)
    if (key === pendingKey(index, field) && fields.some(name => name.endsWith('.') ? field.startsWith(name) : field === name)) {
      store.setPending(index, field, undefined)
    }
  }
}

/**
 * A text field for one camera's setting. What it holds back is kept with the draft, so it keeps
 * SAVE off, and stays, until it is put right.
 */
export function TextField<T>({ store, index, field, label, value, format, parse, write, options = {} }: {
  store: Store
  index: number
  /** `<tab>.<name>`, such as camera.port. */
  field: string
  /** The field's label, for the list of problems. */
  label: string
  value: T
  format: (value: T) => string
  parse: (text: string) => Parsed<T>
  write: (value: T) => void
  options?: FieldOptions
}): JSX.Element {
  const pending = store.pending.value.get(pendingKey(index, field))
  return (
    <Field
      value={value}
      format={format}
      parse={parse}
      write={write}
      held={pending}
      hold={held => store.setPending(index, field, held && { ...held, label })}
      options={options}
    />
  )
}

/** A number with decimals between min and max; empty is no value. */
export function decimal(text: string, min: number, max: number, problem: string): Parsed<number | undefined> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { value: undefined }
  }
  const number = Number(trimmed)
  return /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed) && number >= min && number <= max ? { value: number } : { problem }
}

/** Plain text: empty is no value. */
export function textValue(text: string): Parsed<string | undefined> {
  return { value: text === '' ? undefined : text }
}

/** A whole number within limits; empty is no value. */
export function wholeNumber(text: string, min: number, max: number, problem: string): Parsed<number | undefined> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { value: undefined }
  }
  const number = Number(trimmed)
  return Number.isInteger(number) && number >= min && number <= max && /^\d+$/.test(trimmed) ? { value: number } : { problem }
}
