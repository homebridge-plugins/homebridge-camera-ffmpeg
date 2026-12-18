import type { JSX } from 'preact'

import type { SearchResult } from '../../catalog/search.js'
import type { Catalog, Template } from '../../catalog/types.js'

import { useEffect, useId, useMemo, useState } from 'preact/hooks'

import { isPattern } from '../../catalog/expand.js'
import { loadCatalog } from '../../catalog/load.js'
import { searchCatalog } from '../../catalog/search.js'
import { Icon } from '../../icons.js'
import { modelText as t } from '../../strings.js'
import { useMounted } from '../../useMounted.js'
import { protocolOf } from './model.js'

/** The catalogue as the page has it: loading, loaded, or not loaded. */
export function useCatalog(): Catalog | 'loading' | 'failed' {
  const [catalog, setCatalog] = useState<Catalog | 'loading' | 'failed'>('loading')
  const mounted = useMounted()
  useEffect(() => {
    loadCatalog().then(
      loaded => mounted.current && setCatalog(loaded),
      () => mounted.current && setCatalog('failed'),
    )
  }, [])
  return catalog
}

/** A model's name as the list shows it: the brand in bold. */
export function ModelName({ template }: { template: Template }): JSX.Element {
  return (
    <span class="cf-model-name">
      <strong>{template.brand}</strong>
      {' '}
      {template.model || t.anyModel}
    </span>
  )
}

/** Where a template comes from, as a chip. */
export function TrustChip({ template }: { template: Template }): JSX.Element {
  const label = template.trust === 'verified' && template.verified
    ? t.trust.verified(template.verified.pluginVersion)
    : template.trust === 'generic' ? t.trust.generic : t.trust.community(template.year)
  return (
    <span class={`cf-trust cf-trust-${template.trust}`}>
      {template.trust === 'verified' && <Icon name="check" size={12} />}
      {label}
    </span>
  )
}

/** What a template's stream is, in a few words: RTSP · H.264 · Sound. */
export function streamSummary(template: Template): string {
  if (!isPattern(template.source)) {
    return t.stream.fromCamera
  }
  const protocol = protocolOf(template) ?? t.stream.device
  if (template.trust === 'generic') {
    return [protocol, ...isPattern(template.subSource) ? [t.stream.mainAndSmall] : []].join(' \u00B7 ')
  }
  return [protocol, ...template.h264 ? ['H.264'] : [], ...template.audio ? [t.stream.sound] : []].join(' \u00B7 ')
}

/** The brands with a pattern of their own, for the chips under the search box. */
function brandsOf(catalog: Catalog): Array<Template> {
  return catalog.templates.filter(template => template.trust === 'generic')
}

function Results({ result, query, onChoose, onManual }: { result: SearchResult, query: string, onChoose: (template: Template) => void, onManual: () => void }): JSX.Element {
  const { hits, pattern, didYouMean } = result
  const fuzzy = hits.length > 0 && hits.every(hit => hit.tier === 'fuzzy')
  const shown = fuzzy ? [] : hits.filter(hit => hit.template !== pattern || hit.tier === 'brand')
  const patternListed = shown.some(hit => hit.template === pattern)
  return (
    <div class="cf-model-results">
      {shown.length === 0 && (
        <div class="cf-model-none" role="status">
          <div>{t.noMatch(query.trim())}</div>
          {didYouMean && (
            <div>
              {`${t.didYouMean} `}
              <button type="button" class="btn btn-link cf-link" onClick={() => onChoose(didYouMean)}>
                {`${didYouMean.brand} ${didYouMean.model}`.trim()}
              </button>
              ?
            </div>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <>
          <div class="cf-hidden" role="status">{t.results(shown.length)}</div>
          <div class="cf-model-head" aria-hidden="true">
            <span>{t.columns.model}</span>
            <span>{t.columns.stream}</span>
            <span>{t.columns.source}</span>
          </div>
          <ul class="cf-model-list">
            {shown.map(({ template }) => (
              <li key={template.id}>
                <button type="button" class="cf-model-row" onClick={() => onChoose(template)}>
                  <ModelName template={template} />
                  <span class="cf-model-stream">{streamSummary(template)}</span>
                  <span><TrustChip template={template} /></span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <ul class="cf-model-more">
        {pattern && !patternListed && (
          <li>
            <button type="button" class="cf-model-more-row" onClick={() => onChoose(pattern)}>
              <span>{t.usePattern(pattern.brand)}</span>
              <Icon name="chevronRight" />
            </button>
          </li>
        )}
        <li>
          <button type="button" class="cf-model-more-row" onClick={onManual}>
            <span>{t.enterYourself}</span>
            <Icon name="chevronRight" />
          </button>
        </li>
      </ul>
    </div>
  )
}

/** S04 and S05: a search box over the catalogue, the brands with a pattern, and what matches. */
export function ModelSearch({ query, onQuery, onChoose, onManual }: {
  query: string
  onQuery: (query: string) => void
  onChoose: (template: Template) => void
  onManual: () => void
}): JSX.Element {
  const id = useId()
  const catalog = useCatalog()
  const loaded = typeof catalog === 'object' ? catalog : undefined
  const result = useMemo(() => loaded && query.trim() !== '' ? searchCatalog(loaded.templates, query) : undefined, [loaded, query])
  return (
    <section class="cf-model-find" aria-labelledby={`${id}-title`}>
      <h6 class="cf-group-title" id={`${id}-title`}>{t.findTitle}</h6>
      <div class="cf-model-search">
        <Icon name="search" />
        <input
          type="search"
          class="form-control"
          value={query}
          placeholder={t.searchPlaceholder}
          aria-label={t.searchLabel}
          spellcheck={false}
          autoComplete="off"
          onInput={event => onQuery(event.currentTarget.value)}
        />
      </div>
      {catalog === 'loading' && query.trim() !== '' && <div class="cf-muted" role="status">{t.loading}</div>}
      {catalog === 'failed' && <div class="cf-info-line cf-warning-line" role="alert">{t.loadFailed}</div>}
      {loaded && !result && (
        <div class="cf-model-brands" role="group" aria-label={t.brands}>
          {brandsOf(loaded).map(template => (
            <button type="button" key={template.id} class="btn btn-control cf-button cf-model-brand" onClick={() => onQuery(template.brand)}>
              {template.brand}
            </button>
          ))}
        </div>
      )}
      {result && <Results result={result} query={query} onChoose={onChoose} onManual={onManual} />}
    </section>
  )
}
