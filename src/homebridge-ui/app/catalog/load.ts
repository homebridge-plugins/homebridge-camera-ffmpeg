/**
 * The camera catalogue, fetched the first time the page needs it: it is a file of its own, so the
 * page does not load it for someone who never searches or sets up a camera from a model.
 */
import type { Catalog, Template } from './types.js'

import { useEffect, useState } from 'preact/hooks'

import { useMounted } from '../useMounted.js'

let loading: Promise<Catalog> | undefined
let loaded: Catalog | undefined

export function loadCatalog(): Promise<Catalog> {
  loading ??= import('./catalog.generated.json')
    .then((module) => {
      loaded = module.default as unknown as Catalog
      return loaded
    })
    .catch((error: unknown) => {
      // The next use tries again.
      loading = undefined
      throw error
    })
  return loading
}

/** The catalogue, fetched on first use; 'loading' until it is here. */
export function useCatalog(): Catalog | 'loading' | 'failed' {
  const [catalog, setCatalog] = useState<Catalog | 'loading' | 'failed'>(() => loaded ?? 'loading')
  const mounted = useMounted()
  useEffect(() => {
    if (loaded) {
      return
    }
    loadCatalog().then(
      found => mounted.current && setCatalog(found),
      () => mounted.current && setCatalog('failed'),
    )
  }, [])
  return catalog
}

/** A template's name as people read it, such as Reolink RLC-410W; the id itself for one the catalogue no longer has. */
export function templateName(templates: ReadonlyArray<Template>, id: string, anyModel: string): string {
  const template = templates.find(entry => entry.id === id)
  return template ? `${template.brand} ${template.model || anyModel}` : id
}
