/**
 * The camera catalogue, fetched the first time the page needs it: it is a file of its own, so the
 * page does not load it for someone who never searches.
 */
import type { Catalog } from './types.js'

let loading: Promise<Catalog> | undefined

export function loadCatalog(): Promise<Catalog> {
  loading ??= import('./catalog.generated.json')
    .then(module => module.default as unknown as Catalog)
    .catch((error: unknown) => {
      // The next search tries again.
      loading = undefined
      throw error
    })
  return loading
}
