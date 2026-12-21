/**
 * What changed between two versions of a config value, setting by setting: the list of unsaved
 * changes counts these, the Config changes view marks them, and the tests check that a control
 * changes only its own keys.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { ConfigPath } from './patch.js'

export type ChangeKind = 'added' | 'removed' | 'changed'

export interface Change {
  path: ConfigPath
  kind: ChangeKind
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

// The settings in a section that was added or removed as a whole, each on its own.
function leaves(value: unknown, path: ConfigPath, kind: ChangeKind, into: Array<Change>): void {
  if (isObject(value) && Object.keys(value).length > 0) {
    for (const [key, entry] of Object.entries(value)) {
      leaves(entry, [...path, key], kind, into)
    }
  } else {
    into.push({ path, kind })
  }
}

/**
 * The settings that differ: in each section the removed ones first, then the others in the order
 * of `after`. A list is one setting; so is a value whose type changed, such as "1280" that became
 * 1280.
 */
export function changes(before: unknown, after: unknown, path: ConfigPath = []): Array<Change> {
  const found: Array<Change> = []
  if (isObject(before) && isObject(after)) {
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(after, key)) {
        leaves(before[key], [...path, key], 'removed', found)
      }
    }
    for (const key of Object.keys(after)) {
      if (Object.hasOwn(before, key)) {
        found.push(...changes(before[key], after[key], [...path, key]))
      } else {
        leaves(after[key], [...path, key], 'added', found)
      }
    }
  } else if (!same(before, after)) {
    found.push({ path, kind: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed' })
  }
  return found
}
