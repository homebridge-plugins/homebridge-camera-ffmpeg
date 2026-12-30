/**
 * Edits the plugin's config the way the settings page promises to: the config a user wrote stays
 * theirs. A draft starts as a copy of what was loaded, each change touches only its own key, and a
 * value put back to what it was gets its key back where it was, with the type it had. Opening the
 * page and saving without a change therefore gives the config back unchanged, key for key.
 *
 * A config the page cannot make sense of is left alone: every function here returns its draft
 * unchanged rather than throw.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */

/** Where a value is, from the platform block down: ['cameras', 0, 'videoConfig', 'source']. */
export type ConfigPath = ReadonlyArray<string | number>

type JsonObject = Record<string, unknown>

export interface ConfigDraft {
  /** What the Homebridge UI handed over. Never changed. */
  readonly original: unknown
  /**
   * 'ready' has a platform block to edit and 'empty' has none yet. 'unreadable' is a config whose
   * block or camera list is not what the plugin expects; it is shown as a problem and saved as it is.
   */
  readonly shape: 'ready' | 'empty' | 'unreadable'
  /** The plugin's config blocks as edited so far. The page edits the first and keeps the others. */
  readonly blocks: ReadonlyArray<unknown>
  /** For each camera of the draft, its place in the original list; undefined for a new camera. */
  readonly cameraOrigins: ReadonlyArray<number | undefined>
}

export type CameraState = 'new' | 'edited' | undefined

/** The block the page writes for an installation that has none. The Homebridge UI adds `platform`. */
export const NEW_BLOCK: Readonly<{ name: string, cameras: ReadonlyArray<never> }> = { name: 'Camera FFmpeg', cameras: [] }

// Emptied sections are removed with their last key, except this one, which the plugin requires.
const KEPT_WHEN_EMPTY = 'videoConfig'

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function has(object: JsonObject, key: string): boolean {
  return Object.hasOwn(object, key)
}

// Plain assignment would treat a key named __proto__ as the prototype.
function put(object: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true })
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

// A config is JSON, which always copies and always has a text form. Anything else, such as a value
// that holds itself, is not a config the page can edit.
function copy<T>(value: T): { value: T, copied: boolean } {
  try {
    JSON.stringify(value)
    return { value: structuredClone(value), copied: true }
  } catch {
    return { value, copied: false }
  }
}

/** Whether a control's value is the value the config had, also when the config wrote a number as text. */
function isOriginalValue(value: unknown, original: unknown): boolean {
  if (typeof value === 'number' && typeof original === 'string') {
    return original.trim() !== '' && Number(original) === value
  }
  return same(value, original)
}

function step(node: unknown, key: string | number): { found: boolean, value?: unknown } {
  if (Array.isArray(node)) {
    return typeof key === 'number' && Number.isInteger(key) && key >= 0 && key < node.length ? { found: true, value: node[key] } : { found: false }
  }
  if (isObject(node) && typeof key === 'string' && has(node, key)) {
    return { found: true, value: node[key] }
  }
  return { found: false }
}

function lookup(root: unknown, path: ConfigPath): { found: boolean, value?: unknown } {
  let at: { found: boolean, value?: unknown } = { found: true, value: root }
  for (const key of path) {
    at = step(at.value, key)
    if (!at.found) {
      break
    }
  }
  return at
}

function originalBlock(draft: ConfigDraft): unknown {
  return Array.isArray(draft.original) ? draft.original[0] : undefined
}

/** The same path in the config as loaded; undefined for a camera that was not in it. */
function originalPath(draft: ConfigDraft, path: ConfigPath): ConfigPath | undefined {
  if (path[0] !== 'cameras' || path.length < 2) {
    return path
  }
  const origin = typeof path[1] === 'number' ? draft.cameraOrigins[path[1]] : undefined
  return origin === undefined ? undefined : ['cameras', origin, ...path.slice(2)]
}

function lookupOriginal(draft: ConfigDraft, path: ConfigPath): { found: boolean, value?: unknown } {
  const mapped = originalPath(draft, path)
  return mapped ? lookup(originalBlock(draft), mapped) : { found: false }
}

/** Puts the keys the original had back in the original's order, and the new keys after them. */
function orderLike(object: JsonObject, original: unknown): void {
  if (!isObject(original)) {
    return
  }
  const keys = Object.keys(object)
  const ordered = [...Object.keys(original).filter(key => has(object, key)), ...keys.filter(key => !has(original, key))]
  if (ordered.every((key, index) => key === keys[index])) {
    return
  }
  const values = ordered.map(key => object[key])
  for (const key of keys) {
    delete object[key]
  }
  ordered.forEach((key, index) => put(object, key, values[index]))
}

function describe(blocks: unknown): { shape: ConfigDraft['shape'], cameras: number } {
  if (!Array.isArray(blocks)) {
    return { shape: 'unreadable', cameras: 0 }
  }
  if (blocks.length === 0) {
    return { shape: 'empty', cameras: 0 }
  }
  const block = blocks[0]
  if (!isObject(block)) {
    return { shape: 'unreadable', cameras: 0 }
  }
  if (!has(block, 'cameras')) {
    return { shape: 'ready', cameras: 0 }
  }
  const cameras = block.cameras
  if (!Array.isArray(cameras) || !cameras.every(isObject)) {
    return { shape: 'unreadable', cameras: 0 }
  }
  return { shape: 'ready', cameras: cameras.length }
}

/** Starts a draft from the blocks `homebridge.getPluginConfig()` returned. */
export function loadConfig(blocks: unknown): ConfigDraft {
  const { value: original, copied } = copy(blocks)
  const { shape, cameras } = copied ? describe(original) : { shape: 'unreadable' as const, cameras: 0 }
  return {
    original,
    shape,
    blocks: shape === 'unreadable' ? [] : structuredClone(original as Array<unknown>),
    cameraOrigins: Array.from({ length: cameras }, (_, index) => index),
  }
}

/**
 * Picks up a draft kept from an earlier visit: the config it was loaded from, its blocks and the
 * places of its cameras in that config. Undefined when the parts do not fit together.
 */
export function resumeDraft(original: unknown, blocks: unknown, cameraOrigins: unknown): ConfigDraft | undefined {
  const loaded = loadConfig(original)
  const { value: resumed, copied } = copy(blocks)
  const { shape, cameras } = copied ? describe(resumed) : { shape: 'unreadable' as const, cameras: 0 }
  const before = lookup(originalBlock(loaded), ['cameras']).value
  const count = Array.isArray(before) ? before.length : 0
  const origins = Array.isArray(cameraOrigins) ? cameraOrigins.map(origin => origin ?? undefined) : []
  const fits = origins.length === cameras && origins.every(origin => origin === undefined || (Number.isInteger(origin) && origin >= 0 && origin < count))
    && new Set(origins.filter(origin => origin !== undefined)).size === origins.filter(origin => origin !== undefined).length
  if (loaded.shape === 'unreadable' || shape === 'unreadable' || !fits) {
    return undefined
  }
  return shape === 'empty' ? { ...loaded, shape, blocks: [], cameraOrigins: [] } : settle(loaded, resumed as Array<unknown>, origins as Array<number | undefined>)
}

/**
 * Takes blocks someone else changed, such as the Homebridge UI's own form, as the draft, still
 * measured against the config as loaded. A camera keeps its place in the loaded list while the
 * number of cameras stays the same; after one is added or removed, cameras are matched by name.
 */
export function adoptBlocks(draft: ConfigDraft, blocks: unknown): ConfigDraft {
  const { value: adopted, copied } = copy(blocks)
  const { shape, cameras } = copied ? describe(adopted) : { shape: 'unreadable' as const, cameras: 0 }
  if (draft.shape === 'unreadable' || shape === 'unreadable') {
    return loadConfig(blocks)
  }
  const before = lookup(originalBlock(draft), ['cameras']).value
  const loaded = Array.isArray(before) ? before : []
  let cameraOrigins: Array<number | undefined>
  if (cameras === draft.cameraOrigins.length) {
    cameraOrigins = [...draft.cameraOrigins]
  } else {
    const taken = new Set<number>()
    cameraOrigins = (lookup((adopted as Array<unknown>)[0], ['cameras']).value as Array<JsonObject> | undefined ?? []).map((camera) => {
      const origin = loaded.findIndex((candidate, index) => !taken.has(index) && isObject(candidate) && candidate.name === camera.name)
      if (origin < 0) {
        return undefined
      }
      taken.add(origin)
      return origin
    })
  }
  return { ...draft, shape, blocks: adopted as Array<unknown>, cameraOrigins }
}

/**
 * The blocks for `homebridge.updatePluginConfig()`. A top-level key that was removed is sent as
 * undefined: the Homebridge UI merges the block into the one it holds, so a key that is only left
 * out would stay. `heldKeys` are top-level keys the Homebridge UI may hold from an earlier update,
 * such as one the draft added and then took away again.
 */
export function exportConfig(draft: ConfigDraft, heldKeys: Iterable<string> = []): unknown {
  if (draft.shape === 'unreadable') {
    return copy(draft.original).value
  }
  const blocks = structuredClone(draft.blocks) as Array<unknown>
  const block = blocks[0]
  const before = originalBlock(draft)
  if (isObject(block)) {
    for (const key of [...(isObject(before) ? Object.keys(before) : []), ...heldKeys]) {
      if (!has(block, key)) {
        put(block, key, undefined)
      }
    }
  }
  return blocks
}

/** Whether saving now would change the config. */
export function isChanged(draft: ConfigDraft): boolean {
  return draft.shape !== 'unreadable' && !same(draft.blocks, draft.original)
}

/** The block the page edits, if there is one. */
export function platformBlock(draft: ConfigDraft): Readonly<JsonObject> | undefined {
  const block = draft.blocks[0]
  return isObject(block) ? block : undefined
}

/** The cameras of the draft, in the order of the config. */
export function cameraList(draft: ConfigDraft): ReadonlyArray<Readonly<JsonObject>> {
  const cameras = platformBlock(draft)?.cameras
  return Array.isArray(cameras) ? cameras : []
}

/** The value at a path of the draft; undefined when there is none. */
export function valueAt(draft: ConfigDraft, path: ConfigPath): unknown {
  return lookup(platformBlock(draft), path).value
}

/** The value the loaded config had at a path; undefined when it had none. */
export function originalAt(draft: ConfigDraft, path: ConfigPath): unknown {
  return lookupOriginal(draft, path).value
}

// A block with nothing in it but what a new block has: no cameras, and its name or none.
function isBare(block: unknown): boolean {
  return isObject(block) && Object.entries(block).every(([key, value]) => key === 'cameras' ? same(value, []) : key === 'name' && value === NEW_BLOCK.name)
}

// An installation without a block gets one with its first change, and loses it again when the
// change is undone.
function settle(draft: ConfigDraft, blocks: Array<unknown>, cameraOrigins: ReadonlyArray<number | undefined>): ConfigDraft {
  if (same(draft.original, []) && blocks.length === 1 && isBare(blocks[0])) {
    return { ...draft, shape: 'empty', blocks: [], cameraOrigins: [] }
  }
  return { ...draft, shape: 'ready', blocks, cameraOrigins }
}

function edit(draft: ConfigDraft, change: (block: JsonObject, cameraOrigins: Array<number | undefined>) => boolean): ConfigDraft {
  if (draft.shape === 'unreadable') {
    return draft
  }
  const blocks = structuredClone(draft.blocks) as Array<unknown>
  if (blocks.length === 0) {
    blocks.push(structuredClone(NEW_BLOCK))
  }
  const cameraOrigins = [...draft.cameraOrigins]
  return change(blocks[0] as JsonObject, cameraOrigins) ? settle(draft, blocks, cameraOrigins) : draft
}

/**
 * Writes a value. A value equal to the one the config was loaded with is written as that original,
 * in its original place. With `defaultValue`, a value equal to it is not written at all unless the
 * config spelled it out. A new key goes last in its section, and a missing section is made.
 */
export function setValue(draft: ConfigDraft, path: ConfigPath, value: unknown, options: { defaultValue?: unknown } = {}): ConfigDraft {
  const before = lookupOriginal(draft, path)
  if (value === undefined || ('defaultValue' in options && same(value, options.defaultValue) && !before.found)) {
    return removeValue(draft, path)
  }
  const { value: written, copied } = copy(before.found && isOriginalValue(value, before.value) ? before.value : value)
  if (!copied) {
    return draft
  }
  return edit(draft, (block) => {
    if (path.length === 0) {
      return false
    }
    let node: unknown = block
    for (const key of path.slice(0, -1)) {
      let next = step(node, key).value
      if (!isObject(next) && !Array.isArray(next)) {
        if (!isObject(node) || typeof key !== 'string') {
          return false
        }
        next = {}
        put(node, key, next)
      }
      node = next
    }
    const last = path[path.length - 1]
    if (isObject(node) && typeof last === 'string') {
      put(node, last, written)
    } else if (Array.isArray(node) && typeof last === 'number' && Number.isInteger(last) && last >= 0 && last < node.length) {
      node[last] = written
    } else {
      return false
    }
    // Each section along the way gets its original key order back.
    for (let length = 0; length < path.length; length++) {
      const section = lookup(block, path.slice(0, length)).value
      if (isObject(section)) {
        orderLike(section, lookupOriginal(draft, path.slice(0, length)).value)
      }
    }
    return true
  })
}

/** Removes a key, and with it a section that this leaves empty, unless the config had it empty. */
export function removeValue(draft: ConfigDraft, path: ConfigPath): ConfigDraft {
  if (path.length === 0 || !lookup(platformBlock(draft), path).found) {
    return draft
  }
  if (path.length === 2 && path[0] === 'cameras' && typeof path[1] === 'number') {
    return removeCamera(draft, path[1])
  }
  return edit(draft, (block) => {
    for (let length = path.length; length > 0; length--) {
      const parent = lookup(block, path.slice(0, length - 1)).value
      const key = path[length - 1]
      if (length < path.length) {
        const section = step(parent, key).value
        const isCamera = length === 2 && path[0] === 'cameras'
        const wasEmpty = same(lookupOriginal(draft, path.slice(0, length)).value, {})
        if (!isObject(section) || Object.keys(section).length > 0 || key === KEPT_WHEN_EMPTY || isCamera || wasEmpty) {
          break
        }
      }
      if (isObject(parent) && typeof key === 'string') {
        delete parent[key]
      } else if (Array.isArray(parent) && typeof key === 'number') {
        parent.splice(key, 1)
      } else {
        break
      }
    }
    return true
  })
}

/** Adds a camera after the others. */
export function addCamera(draft: ConfigDraft, camera: Readonly<JsonObject>): ConfigDraft {
  const { value: added, copied } = copy(camera)
  if (!copied || !isObject(added)) {
    return draft
  }
  return edit(draft, (block, cameraOrigins) => {
    if (!Array.isArray(block.cameras)) {
      put(block, 'cameras', [])
    }
    (block.cameras as Array<unknown>).push(added)
    cameraOrigins.push(undefined)
    return true
  })
}

/** Removes the camera at a place in the draft's list. */
export function removeCamera(draft: ConfigDraft, index: number): ConfigDraft {
  if (!cameraList(draft)[index]) {
    return draft
  }
  return edit(draft, (block, cameraOrigins) => {
    (block.cameras as Array<unknown>).splice(index, 1)
    cameraOrigins.splice(index, 1)
    return true
  })
}

/** Puts the cameras in another order: `order` has, for each place, the place the camera has now. */
export function orderCameras(draft: ConfigDraft, order: ReadonlyArray<number>): ConfigDraft {
  const count = cameraList(draft).length
  if (order.length !== count || new Set(order).size !== count || order.some(place => !(place in cameraList(draft))) || order.every((place, index) => place === index)) {
    return draft
  }
  return edit(draft, (block, cameraOrigins) => {
    const cameras = [...block.cameras as Array<unknown>]
    const origins = [...cameraOrigins]
    order.forEach((place, index) => {
      (block.cameras as Array<unknown>)[index] = cameras[place]
      cameraOrigins[index] = origins[place]
    })
    return true
  })
}

/** The places, in the loaded config, of the cameras the draft no longer has. */
export function removedCameras(draft: ConfigDraft): Array<number> {
  const before = lookup(originalBlock(draft), ['cameras']).value
  const count = draft.shape !== 'unreadable' && Array.isArray(before) ? before.length : 0
  return Array.from({ length: count }, (_, index) => index).filter(index => !draft.cameraOrigins.includes(index))
}

/** A camera as loaded, by its place in the config as loaded; for one the draft no longer has. */
export function loadedCamera(draft: ConfigDraft, originalIndex: number): unknown {
  return lookup(originalBlock(draft), ['cameras', originalIndex]).value
}

/** Brings back a removed camera as it was loaded, where it was among the cameras it came with. */
export function restoreCamera(draft: ConfigDraft, originalIndex: number): ConfigDraft {
  if (!removedCameras(draft).includes(originalIndex)) {
    return draft
  }
  const camera = lookup(originalBlock(draft), ['cameras', originalIndex]).value
  return edit(draft, (block, cameraOrigins) => {
    if (!Array.isArray(block.cameras)) {
      put(block, 'cameras', [])
      orderLike(block, originalBlock(draft))
    }
    const later = cameraOrigins.findIndex(origin => origin === undefined || origin > originalIndex)
    const place = later < 0 ? cameraOrigins.length : later;
    (block.cameras as Array<unknown>).splice(place, 0, structuredClone(camera))
    cameraOrigins.splice(place, 0, originalIndex)
    return true
  })
}

/** Puts a camera back to what was loaded. A new camera has nothing to go back to. */
export function revertCamera(draft: ConfigDraft, index: number): ConfigDraft {
  const origin = draft.cameraOrigins[index]
  if (origin === undefined || !cameraList(draft)[index]) {
    return draft
  }
  const camera = lookup(originalBlock(draft), ['cameras', origin]).value
  return edit(draft, (block) => {
    (block.cameras as Array<unknown>)[index] = structuredClone(camera)
    return true
  })
}

/** Whether a camera of the draft is new, or differs from the loaded config. */
export function cameraState(draft: ConfigDraft, index: number): CameraState {
  const camera = cameraList(draft)[index]
  if (!camera) {
    return undefined
  }
  const origin = draft.cameraOrigins[index]
  if (origin === undefined) {
    return 'new'
  }
  return same(camera, lookup(originalBlock(draft), ['cameras', origin]).value) ? undefined : 'edited'
}
