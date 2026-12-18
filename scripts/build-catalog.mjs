#!/usr/bin/env node
/**
 * Builds the settings page's camera catalogue from the configurations users shared in
 * docs/_configs, the brands' patterns in catalog/brands and the fixes in catalog/overrides:
 *
 *   node scripts/build-catalog.mjs
 *
 * Writes src/homebridge-ui/app/catalog/catalog.generated.json and catalog/report.md (what was
 * left out, and why). Run it after changing any of those inputs and commit both files; a test
 * builds the catalogue again and fails when they differ. The build stops when the result would
 * hold an address, a user name, a password, a token or a serial number from the shared pages.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runnerImport } from 'vite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const at = (...parts) => join(ROOT, ...parts)

/** The .md or .json files of a folder, by name. */
function files(folder, extension) {
  return existsSync(folder) ? readdirSync(folder).filter(file => file.endsWith(extension)).sort() : []
}

// The builder is TypeScript that shares the settings page's source parser; Vite runs it as it is.
const { module: builder } = await runnerImport(at('src/homebridge-ui/app/catalog/build.ts'), { configFile: false, root: ROOT, logLevel: 'error' })

const pages = files(at('docs/_configs'), '.md').map(file => ({ file, text: readFileSync(at('docs/_configs', file), 'utf8') }))
const names = JSON.parse(readFileSync(at('catalog/names.json'), 'utf8'))
const patterns = files(at('catalog/brands'), '.json').map(file => ({ file, template: JSON.parse(readFileSync(at('catalog/brands', file), 'utf8')) }))
const notPrivate = JSON.parse(readFileSync(at('catalog/not-private.json'), 'utf8')).values
const overrides = Object.fromEntries(files(at('catalog/overrides'), '.json').map(file => [file.replace(/\.json$/, ''), JSON.parse(readFileSync(at('catalog/overrides', file), 'utf8'))]))

const { catalog, report } = builder.buildCatalog({ pages, names, notPrivate, patterns, overrides })
writeFileSync(at('src/homebridge-ui/app/catalog/catalog.generated.json'), `${JSON.stringify(catalog)}\n`)
writeFileSync(at('catalog/report.md'), builder.reportText(report))
console.log(`${report.templates} templates (${report.community} shared, ${report.patterns} brand patterns), ${report.skipped.length} configurations left out; see catalog/report.md`)
