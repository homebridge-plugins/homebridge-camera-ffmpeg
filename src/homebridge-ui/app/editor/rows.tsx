/**
 * The parts the editor's tabs are made of: a setting row (label and one line of help on the left,
 * the control on the right, stacked on a phone), switches, choice cards, segmented choices and
 * text fields that hold back what cannot go into the config.
 */
import type { ComponentChildren, JSX } from 'preact'

import type { Store } from '../store.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { Icon } from '../icons.js'
import { pendingKey } from '../store.js'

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
export function Collapsible({ title, children, open: initiallyOpen = false }: { title: ComponentChildren, children: ComponentChildren, open?: boolean }): JSX.Element {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <section class="cf-collapse">
      <div class="cf-collapse-head">
        <button type="button" class="cf-collapse-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} />
          {title}
        </button>
      </div>
      {open && <div class="cf-collapse-body">{children}</div>}
    </section>
  )
}

/** What a field makes of its text: a value for the config, or what is wrong with it. */
export type Parsed<T> = { value: T, problem?: undefined } | { value?: undefined, problem: string }

/**
 * A text field for one camera's setting. While the user types, the field keeps the text; what
 * makes sense goes into the draft at once, and what does not is held back with its problem, which
 * keeps SAVE off until it is put right.
 */
export function TextField<T>({ store, index, field, label, value, format, parse, write, id, secret = false, numeric = false, placeholder, disabled = false, mono = false, multiline = false, describedBy, autoComplete }: {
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
  id?: string
  /** Shown as dots, like a password. */
  secret?: boolean
  /** Asks a phone for its number keys. */
  numeric?: boolean
  placeholder?: string
  disabled?: boolean
  mono?: boolean
  multiline?: boolean
  describedBy?: string
  autoComplete?: string
}): JSX.Element {
  const pending = store.pending.value.get(pendingKey(index, field))
  const shown = pending?.text ?? format(value)
  const [text, setText] = useState(shown)
  const [focused, setFocused] = useState(false)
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
      store.setPending(index, field, { text: next, problem: parsed.problem, label })
    } else {
      store.setPending(index, field, undefined)
      write(parsed.value)
    }
  }
  const props = {
    id,
    'class': `form-control${mono ? ' cf-mono' : ''}${pending ? ' is-invalid' : ''}`,
    'value': text,
    placeholder,
    disabled,
    'spellcheck': false,
    autoComplete,
    'aria-invalid': pending ? true : undefined,
    'aria-describedby': [pending ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined,
    'onFocus': () => setFocused(true),
    'onBlur': () => setFocused(false),
  }
  return (
    <>
      {multiline
        ? <textarea {...props} rows={3} onInput={event => onInput(event.currentTarget.value)} />
        : secret
          ? <input {...props} type="password" onInput={event => onInput(event.currentTarget.value)} />
          : <input {...props} type="text" inputMode={numeric ? 'decimal' : undefined} onInput={event => onInput(event.currentTarget.value)} />}
      {pending && <div class="invalid-feedback cf-field-problem" id={problemId}>{pending.problem}</div>}
    </>
  )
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
