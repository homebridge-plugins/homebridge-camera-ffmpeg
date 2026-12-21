// The camera catalogue's inputs, read as scripts/build-catalog.mjs reads them.
import type { BuildInput } from './build.js'
import type { Catalog } from './types.js'

import { existsSync, readdirSync, readFileSync } from 'node:fs'

const root = new URL('../../../../', import.meta.url)

function at(path: string): URL {
  return new URL(path, root)
}

function files(folder: string, extension: string): Array<string> {
  return existsSync(at(folder)) ? readdirSync(at(folder)).filter(file => file.endsWith(extension)).sort() : []
}

function json<T>(path: string): T {
  return JSON.parse(readFileSync(at(path), 'utf8')) as T
}

export function catalogInputs(): BuildInput {
  return {
    pages: files('docs/_configs/', '.md').map(file => ({ file, text: readFileSync(at(`docs/_configs/${file}`), 'utf8') })),
    names: json('catalog/names.json'),
    notPrivate: json<{ values: Array<string> }>('catalog/not-private.json').values,
    patterns: files('catalog/brands/', '.json').map(file => ({ file, template: json(`catalog/brands/${file}`) })),
    overrides: Object.fromEntries(files('catalog/overrides/', '.json').map(file => [file.replace(/\.json$/, ''), json(`catalog/overrides/${file}`)])),
  }
}

/** The catalogue as committed, and its bytes. */
export function committedCatalog(): { catalog: Catalog, text: string, report: string } {
  const text = readFileSync(at('src/homebridge-ui/app/catalog/catalog.generated.json'), 'utf8')
  return { catalog: JSON.parse(text) as Catalog, text, report: readFileSync(at('catalog/report.md'), 'utf8') }
}
