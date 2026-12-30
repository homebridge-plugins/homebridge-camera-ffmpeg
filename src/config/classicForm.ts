/**
 * The form the Homebridge UI makes from config.schema.json, the classic form, and what of its
 * version of the config belongs in the draft.
 *
 * The form rewrites the config as soon as it opens, before the user touches it, and does not say
 * so: it fills in a value for every switch and default, drops the settings the schema does not
 * have and the empty ones, and turns text into the type the schema gives. So the config it holds
 * is never taken as it is. Only the difference between two of its versions is the user's, and that
 * difference is applied to the draft.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { ConfigDraft, ConfigPath } from './patch.js'

import { addCamera, adoptBlocks, cameraList, orderCameras, removeCamera, removeValue, setValue } from './patch.js'

/** A version of the config the Homebridge UI holds, and where each of its cameras was in the config as loaded. */
export interface HeldConfig {
  blocks: unknown
  origins: ReadonlyArray<number | undefined>
}

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Whether a value is one the form writes by itself, and the plugin does the same without. */
export function isFormDefault(path: ConfigPath, value: unknown): boolean {
  return value === false
    || (path.at(-1) === 'acodec' && value === 'libfdk_aac')
    || (path.length === 1 && path[0] === 'name' && value === 'Camera FFmpeg')
}

function own(value: unknown, key: string): unknown {
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined
}

/** Applies the difference between two versions of a value to the draft, key by key. */
function applyChange(draft: ConfigDraft, path: ConfigPath, before: unknown, after: unknown): ConfigDraft {
  if (same(before, after)) {
    return draft
  }
  if (isObject(after) || (after === undefined && isObject(before))) {
    const keys = new Set([...Object.keys(isObject(before) ? before : {}), ...Object.keys(isObject(after) ? after : {})])
    return [...keys].reduce((next, key) => applyChange(next, [...path, key], own(before, key), own(after, key)), draft)
  }
  return after === undefined ? removeValue(draft, path) : setValue(draft, path, after, isFormDefault(path, after) ? { defaultValue: after } : {})
}

function cameras(blocks: unknown): Array<unknown> | undefined {
  const list = own(Array.isArray(blocks) ? blocks[0] : undefined, 'cameras')
  return Array.isArray(list) ? list : undefined
}

/** For each camera of a version of the list, its place in the version before it. */
function matchCameras(before: ReadonlyArray<unknown>, after: ReadonlyArray<unknown>): Array<number | undefined> {
  const places: Array<number | undefined> = after.map(() => undefined)
  const ways: Array<(camera: unknown, index: number, candidate: unknown, place: number) => boolean> = [
    (camera, index, candidate, place) => index === place && same(camera, candidate),
    (camera, _, candidate) => same(camera, candidate),
    (camera, _, candidate) => own(camera, 'name') === own(candidate, 'name'),
    // Renamed; after a removal the places say nothing.
    (_, index, __, place) => index === place && after.length >= before.length,
  ]
  for (const matches of ways) {
    after.forEach((camera, index) => {
      if (places[index] === undefined) {
        const place = before.findIndex((candidate, at) => !places.includes(at) && matches(camera, index, candidate, at))
        places[index] = place < 0 ? undefined : place
      }
    })
  }
  return places
}

/**
 * Takes over what the user changed in the classic form: the difference between the version of the
 * config the form held before and the one it holds now. Gives the draft, and where the form's
 * cameras were in the config as loaded, for the next difference.
 */
export function adoptFormChanges(draft: ConfigDraft, before: HeldConfig, now: unknown): { draft: ConfigDraft, origins: ReadonlyArray<number | undefined> } {
  if (same(before.blocks, now)) {
    return { draft, origins: before.origins }
  }
  const [from, to] = [cameras(before.blocks) ?? [], cameras(now) ?? []]
  const block = Array.isArray(now) ? now[0] : undefined
  if (draft.shape === 'unreadable' || !isObject(block) || !to.every(isObject)) {
    const adopted = adoptBlocks(draft, now)
    return { draft: adopted, origins: adopted.cameraOrigins }
  }
  const settings = (value: unknown): JsonObject => Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter(([key]) => key !== 'cameras'))
  let next = applyChange(draft, [], settings(Array.isArray(before.blocks) ? before.blocks[0] : undefined), settings(block))

  // A camera of the form is the one of the draft from the same place in the config as loaded, or,
  // for a new one, of the same name. The draft may have deleted it since.
  const inDraft = from.map((camera, place) => {
    const origin = before.origins[place]
    return origin !== undefined
      ? draft.cameraOrigins.indexOf(origin)
      : draft.cameraOrigins.findIndex((candidate, index) => candidate === undefined && cameraList(draft)[index]?.name === own(camera, 'name'))
  })
  const places = matchCameras(from, to)
  const targets = to.map((camera, index) => {
    const place = places[index]
    const target = place === undefined ? cameraList(next).length : inDraft[place]
    if (place === undefined) {
      next = applyChange(addCamera(next, {}), ['cameras', target], {}, camera)
    } else if (target >= 0) {
      next = applyChange(next, ['cameras', target], from[place], camera)
    }
    return target
  })
  // The form's cameras take the places they have among the draft's, in the order of the form.
  const found = targets.filter(target => target >= 0)
  const slots = [...found].sort((a, b) => a - b)
  const order = cameraList(next).map((_, index) => index)
  slots.forEach((slot, index) => {
    order[slot] = found[index]
  })
  next = orderCameras(next, order)
  const origins = to.map((_, index) => {
    const place = places[index]
    return place === undefined ? undefined : before.origins[place]
  })
  const gone = inDraft.filter((target, place) => target >= 0 && !places.includes(place)).sort((a, b) => b - a)
  return { draft: gone.reduce(removeCamera, next), origins }
}
