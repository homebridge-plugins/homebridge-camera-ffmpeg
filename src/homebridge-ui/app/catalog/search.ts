/**
 * Finding a camera in the catalogue by what someone types: a brand, a model, or both, as people
 * write them ("reolink 410", "RLC-410W", "tapo c200"). No library: the catalogue is small.
 *
 * Text is compared without case, spaces or punctuation, so "rlc 410", "RLC-410" and "rlc410" are
 * the same. A brand at the start of the query narrows the search to that brand. Matches rank as
 * exact, then the start of a model, then anywhere in it, then another name of it; a query that
 * matches none of those finds models a typing mistake or two away, offered as "Did you mean".
 */
import type { Template } from './types.js'

export type Tier = 'exact' | 'prefix' | 'substring' | 'alias' | 'brand' | 'fuzzy'

export interface Hit {
  template: Template
  tier: Tier
}

export interface SearchResult {
  /** Models, best first; a brand's pattern first when only the brand was typed. */
  hits: Array<Hit>
  /** The brand's pattern, for "Don't see your model? Use the … pattern". */
  pattern?: Template
  /** When only a typing mistake explains the query: the closest model. */
  didYouMean?: Template
}

const TIERS: ReadonlyArray<Tier> = ['exact', 'prefix', 'substring', 'alias', 'brand', 'fuzzy']

/** Text as search compares it: lower case, letters and digits only. */
export function searchKey(text: string): string {
  return text.normalize('NFKD').toLowerCase().replace(/[^a-z\d]/g, '')
}

/** The number of single-character edits, swaps of neighbours included, from a to b; stops above most. */
export function editDistance(a: string, b: string, most = Number.POSITIVE_INFINITY): number {
  if (Math.abs(a.length - b.length) > most) {
    return most + 1
  }
  let before: Array<number> = []
  let previous = Array.from({ length: b.length + 1 }, (_, at) => at)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let smallest = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let value = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, before[j - 2] + 1)
      }
      row.push(value)
      smallest = Math.min(smallest, value)
    }
    if (smallest > most) {
      return most + 1
    }
    before = previous
    previous = row
  }
  return previous[b.length]
}

/** How many typing mistakes a query of this length may have: none when short. */
function allowedMistakes(length: number): number {
  return length < 4 ? 0 : length < 8 ? 1 : 2
}

interface Brand {
  name: string
  keys: Array<string>
  pattern?: Template
}

/** The brands of the catalogue, each with the names it is searched by. */
function brandsOf(templates: ReadonlyArray<Template>): Array<Brand> {
  const brands = new Map<string, Brand>()
  for (const template of templates) {
    const key = searchKey(template.brand)
    const brand = brands.get(key) ?? { name: template.brand, keys: [key] }
    if (template.trust === 'generic') {
      brand.pattern = template
      brand.keys.push(...(template.aliases ?? []).map(searchKey))
    }
    brands.set(key, brand)
  }
  return [...brands.values()]
}

/** The brand a query starts with, the longest name first, and what follows it. */
function brandAt(query: string, brands: ReadonlyArray<Brand>): { brand: Brand, rest: string } | undefined {
  const words = query.trim().split(/\s+/)
  let found: { brand: Brand, rest: string, length: number } | undefined
  for (let count = words.length; count >= 1; count--) {
    const key = searchKey(words.slice(0, count).join(''))
    for (const brand of brands) {
      // A brand name typed together with a model ("reolink410") counts too.
      const name = brand.keys.find(name => key === name || (count === 1 && key.startsWith(name) && name.length >= 3))
      if (name !== undefined && (found === undefined || name.length > found.length)) {
        found = { brand, rest: searchKey(words.slice(count).join('')) + (key === name ? '' : key.slice(name.length)), length: name.length }
      }
    }
    if (found) {
      return found
    }
  }
  return undefined
}

/** How well a model matches, or undefined. */
function tierOf(template: Template, query: string, inBrand: boolean): Tier | undefined {
  const model = searchKey(template.model)
  const full = searchKey(`${template.brand}${template.model}`)
  const aliases = (template.aliases ?? []).map(searchKey)
  if (model === query || (!inBrand && full === query)) {
    return 'exact'
  }
  if (model.startsWith(query) || (!inBrand && full.startsWith(query))) {
    return 'prefix'
  }
  if (model.includes(query) || (!inBrand && full.includes(query))) {
    return 'substring'
  }
  if (aliases.some(alias => alias.includes(query))) {
    return 'alias'
  }
  return undefined
}

/** The edit distance from a query to a model, or to as much of it as was typed. */
function closeness(template: Template, query: string, inBrand: boolean): number {
  const most = allowedMistakes(query.length)
  const names = [searchKey(template.model), ...(template.aliases ?? []).map(searchKey)]
  if (!inBrand) {
    names.push(searchKey(`${template.brand}${template.model}`))
  }
  return Math.min(...names.filter(Boolean).flatMap(name => [editDistance(query, name, most), editDistance(query, name.slice(0, query.length), most)]))
}

/** Better first: tier, then where the match is and how much of the model it covers, then trust and age. */
function compare(query: string) {
  const TRUST = { verified: 0, community: 1, generic: 2 }
  return (a: Hit & { distance?: number }, b: Hit & { distance?: number }): number => {
    const at = (hit: Hit): number => searchKey(hit.template.model).indexOf(query)
    return TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier)
      || (a.distance ?? 0) - (b.distance ?? 0)
      || (a.tier === 'substring' ? at(a) - at(b) : 0)
      || searchKey(a.template.model).length - searchKey(b.template.model).length
      || TRUST[a.template.trust] - TRUST[b.template.trust]
      || (b.template.year ?? 0) - (a.template.year ?? 0)
      || a.template.id.localeCompare(b.template.id)
  }
}

export function searchCatalog(templates: ReadonlyArray<Template>, typed: string, limit = 10): SearchResult {
  const query = searchKey(typed)
  if (query === '') {
    return { hits: [] }
  }
  const brands = brandsOf(templates)
  let found = brandAt(typed, brands)
  // A brand typed with a mistake, alone: "hikvison".
  if (!found && !/\s/.test(typed.trim())) {
    const most = allowedMistakes(query.length)
    const close = brands.map(brand => ({ brand, distance: Math.min(...brand.keys.map(key => editDistance(query, key, most))) }))
      .filter(entry => entry.distance <= most)
      .sort((a, b) => a.distance - b.distance)[0]
    if (close && most > 0) {
      found = { brand: close.brand, rest: '' }
    }
  }
  const models = templates.filter(template => template.trust !== 'generic')
  // A brand covers the brands whose names start with it: TP-Link covers TP-Link Tapo.
  const brandKey = found && searchKey(found.brand.name)
  const inBrand = (template: Template): boolean => brandKey !== undefined && searchKey(template.brand).startsWith(brandKey)
  const patterns = templates.filter(template => template.trust === 'generic' && inBrand(template))
  const pattern = found?.brand.pattern ?? (patterns.length === 1 ? patterns[0] : undefined)
  if (found && found.rest === '') {
    const own = models.filter(inBrand)
    const hits: Array<Hit> = [...(pattern ? [pattern] : []), ...own].map(template => ({ template, tier: 'brand' as const }))
    hits.sort(compare(''))
    return { hits: hits.slice(0, limit), ...pattern && { pattern } }
  }
  const scope = found ? models.filter(inBrand) : models
  const rest = found ? found.rest : query
  const matched = scope.flatMap((template) => {
    const tier = tierOf(template, rest, found !== undefined)
    return tier ? [{ template, tier }] : []
  })
  if (matched.length > 0) {
    return { hits: matched.sort(compare(rest)).slice(0, limit), ...pattern && { pattern } }
  }
  const most = allowedMistakes(rest.length)
  const close = scope.map(template => ({ template, tier: 'fuzzy' as const, distance: closeness(template, rest, found !== undefined) }))
    .filter(hit => hit.distance <= most)
    .sort(compare(rest))
    .slice(0, limit)
  return {
    hits: close.map(({ template, tier }) => ({ template, tier })),
    ...pattern && { pattern },
    ...close.length > 0 && { didYouMean: close[0].template },
  }
}

/**
 * The template for a camera ONVIF names by maker and model: its model's when the model is in the
 * catalogue under that name, else the brand's pattern, else none.
 */
export function templateForDevice(templates: ReadonlyArray<Template>, manufacturer: string | undefined, model: string | undefined): Template | undefined {
  const maker = searchKey(manufacturer ?? '')
  if (maker === '') {
    return undefined
  }
  const ofBrand = templates.filter(template => searchKey(template.brand).startsWith(maker) || [template.brand, ...(template.trust === 'generic' ? template.aliases ?? [] : [])].some(name => searchKey(name) === maker))
  const name = searchKey(model ?? '')
  const exact = name === ''
    ? undefined
    : ofBrand.filter(template => template.trust !== 'generic' && (searchKey(template.model) === name || (template.aliases ?? []).some(alias => searchKey(alias) === name)))
      .map(template => ({ template, tier: 'exact' as const }))
      .sort(compare(name))[0]
  if (exact) {
    return exact.template
  }
  // The pattern of the maker's own name only: TP-Link's other cameras are not Tapo cameras.
  return ofBrand.find(template => template.trust === 'generic' && [template.brand, ...template.aliases ?? []].some(name => searchKey(name) === maker))
}
