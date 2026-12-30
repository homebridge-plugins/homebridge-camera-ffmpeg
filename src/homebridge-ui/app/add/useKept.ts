import type { Store } from '../store.js'

/**
 * A field of the form for a new camera, as useState has it. It stays while the page is open, so
 * that a look at another camera or at Plugin Settings loses nothing; adding the camera and Cancel
 * forget it (see Store.forgetAddForm).
 */
export function useKept<T>(store: Store, key: string, initial: T): [T, (next: T | ((current: T) => T)) => void] {
  const read = (): T => store.addForm.value.has(key) ? store.addForm.value.get(key) as T : initial
  return [read(), next => store.keepAddForm(key, typeof next === 'function' ? (next as (current: T) => T)(read()) : next)]
}
