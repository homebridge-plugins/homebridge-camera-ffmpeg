/**
 * A camera's settings as the lines of its JSON, each marked as it differs from the config as
 * loaded: added (+), removed (−) or changed (~). Removed settings show where they were. Passwords,
 * in addresses and of their own, are hidden; the lines are for reading, COPY JSON has the real thing.
 */
import { hidePasswords } from '../../../config/secrets.js'

export type LineMark = 'added' | 'removed' | 'changed' | undefined

export interface ConfigLine {
  text: string
  mark: LineMark
}

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A password of its own, such as the ONVIF link's or the one a camera talks back with. */
const PASSWORD_LABEL = '"password": '

function shown(value: unknown, label: string): string {
  if (typeof value === 'string' && label === PASSWORD_LABEL && value !== '') {
    return JSON.stringify(MASK)
  }
  return typeof value === 'string' ? JSON.stringify(hidePasswords(value, MASK)) : JSON.stringify(value) ?? 'null'
}

// A value that is all one mark: each of its lines carries it.
function whole(value: unknown, indent: string, label: string, comma: string, mark: LineMark, out: Array<ConfigLine>): void {
  if (isObject(value) && Object.keys(value).length > 0) {
    out.push({ text: `${indent}${label}{`, mark })
    const keys = Object.keys(value)
    keys.forEach((key, at) => whole(value[key], `${indent}  `, `${JSON.stringify(key)}: `, at < keys.length - 1 ? ',' : '', mark, out))
    out.push({ text: `${indent}}${comma}`, mark })
  } else if (Array.isArray(value) && value.length > 0) {
    out.push({ text: `${indent}${label}[`, mark })
    value.forEach((entry, at) => whole(entry, `${indent}  `, '', at < value.length - 1 ? ',' : '', mark, out))
    out.push({ text: `${indent}]${comma}`, mark })
  } else {
    out.push({ text: `${indent}${label}${shown(value, label)}${comma}`, mark })
  }
}

function walk(before: unknown, after: unknown, indent: string, label: string, comma: string, out: Array<ConfigLine>): void {
  if (isObject(before) && isObject(after)) {
    out.push({ text: `${indent}${label}{`, mark: undefined })
    // The draft keeps the loaded order and puts new settings last; removed ones go where they were.
    const entries: Array<[string, 'kept' | 'removed' | 'added']> = [
      ...Object.keys(before).map(key => [key, Object.hasOwn(after, key) ? 'kept' : 'removed'] as [string, 'kept' | 'removed']),
      ...Object.keys(after).filter(key => !Object.hasOwn(before, key)).map(key => [key, 'added'] as [string, 'added']),
    ]
    entries.forEach(([key, how], at) => {
      const name = `${JSON.stringify(key)}: `
      const next = at < entries.length - 1 ? ',' : ''
      if (how === 'kept') {
        walk(before[key], after[key], `${indent}  `, name, next, out)
      } else {
        whole(how === 'added' ? after[key] : before[key], `${indent}  `, name, next, how, out)
      }
    })
    out.push({ text: `${indent}}${comma}`, mark: undefined })
  } else if (JSON.stringify(before) === JSON.stringify(after)) {
    whole(after, indent, label, comma, undefined, out)
  } else {
    whole(after, indent, label, comma, before === undefined ? 'added' : 'changed', out)
  }
}

/** The lines of `after`, marked against `before`; for a new camera, `before` is undefined. */
export function configLines(before: unknown, after: unknown): Array<ConfigLine> {
  const out: Array<ConfigLine> = []
  walk(before, after, '', '', '', out)
  return out
}
