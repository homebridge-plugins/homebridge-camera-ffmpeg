// Search with the real catalogue: the brand and model names people shared.
import type { Template } from './types.js'

import { describe, expect, it } from 'vitest'

import { committedCatalog } from './catalog.test.helper.js'
import { editDistance, searchCatalog, searchKey, templateForDevice } from './search.js'

const { templates } = committedCatalog().catalog

/** The top results as "Brand Model (tier)". */
function top(query: string, count = 3): Array<string> {
  return searchCatalog(templates, query).hits.slice(0, count).map(({ template, tier }) => `${template.brand} ${template.model || 'pattern'} (${tier})`)
}

function named(template: Template | undefined): string | undefined {
  return template && `${template.brand} ${template.model || 'pattern'}`
}

describe('searching the catalogue', () => {
  it('compares without case, spaces or punctuation', () => {
    expect(searchKey('RLC-410 W')).toBe('rlc410w')
    expect(top('rlc 410w', 1)).toEqual(['Reolink RLC-410W (exact)'])
    expect(top('RLC410W', 1)).toEqual(['Reolink RLC-410W (exact)'])
  })

  it('finds a model by brand and part of the model, the closer match first', () => {
    expect(top('reolink 410')).toEqual(['Reolink RLC-410 (substring)', 'Reolink RLC-410W (substring)'])
    expect(searchCatalog(templates, 'reolink 410').pattern?.id).toBe('reolink/generic')
  })

  it('ranks an exact model before one that starts with it, and that before one that holds it', () => {
    expect(top('ds-2cd2', 4).every(line => line.startsWith('Hikvision DS-2CD2') && line.endsWith('(prefix)'))).toBe(true)
    expect(top('c920', 1)).toEqual(['Logitech HD Pro Webcam C920 (substring)'])
    expect(top('dcs-933l', 1)).toEqual(['D-Link DCS-933L (exact)'])
  })

  it('takes a brand typed with the model, and a brand that another one\'s name starts with', () => {
    expect(top('tapo c200', 1)).toEqual(['TP-Link Tapo C200 (exact)'])
    expect(top('tp-link c200', 1)).toEqual(['TP-Link Tapo C200 (exact)'])
    expect(top('amcrest ip4m', 1)).toEqual(['Amcrest IP4M-1026 (prefix)'])
  })

  it('finds a model by another name it was shared under', () => {
    expect(top('unifi protect', 1)).toEqual(['Ubiquiti pattern (brand)'])
    expect(top('docker-wyze-bridge', 1)).toEqual(['Wyze Cam v2 / v3 / Pan / Doorbell / Outdoor (alias)'])
  })

  it('lists the brand\'s pattern first, then its models, for a brand alone', () => {
    const hits = top('foscam', 10)
    expect(hits[0]).toBe('Foscam pattern (brand)')
    expect(hits.slice(1).every(line => line.startsWith('Foscam ') && !line.includes('pattern'))).toBe(true)
    expect(hits.length).toBeGreaterThan(5)
  })

  it('offers the closest model for a typing mistake, and a brand typed wrong', () => {
    const result = searchCatalog(templates, 'rlc-41ow')
    expect(named(result.didYouMean)).toBe('Reolink RLC-410W')
    expect(result.hits[0].tier).toBe('fuzzy')
    expect(top('hikvison', 1)).toEqual(['Hikvision pattern (brand)'])
    expect(searchCatalog(templates, 'c2OO').didYouMean).toBeUndefined()
  })

  it('finds nothing for what no camera is called, and for nothing typed', () => {
    expect(searchCatalog(templates, 'zzqx 9999').hits).toEqual([])
    expect(searchCatalog(templates, '  ').hits).toEqual([])
  })

  it('shows at most ten results', () => {
    expect(searchCatalog(templates, 'cam').hits.length).toBeLessThanOrEqual(10)
  })

  it('counts a swap of neighbours as one mistake, and stops counting past the limit', () => {
    expect(editDistance('rlc410w', 'rlc401w')).toBe(1)
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('abcdefgh', 'zzzzzzzz', 2)).toBe(3)
  })
})

describe('the template for a camera ONVIF found', () => {
  it('is the model\'s when ONVIF names a model the catalogue has', () => {
    expect(templateForDevice(templates, 'Reolink', 'RLC-410W')?.id).toBe('reolink/rlc-410w')
    expect(templateForDevice(templates, 'tp-link', 'C200')?.id).toBe('tp-link-tapo/c200')
  })

  it('is the brand\'s pattern for another model of a brand with one', () => {
    expect(templateForDevice(templates, 'HIKVISION', 'DS-2CD2386G2-I')?.id).toBe('hikvision/generic')
    expect(templateForDevice(templates, 'Dahua', 'IPC-HDW2431T')?.id).toBe('dahua/generic')
  })

  it('is none for a maker the catalogue does not know, or one with no clear pattern', () => {
    expect(templateForDevice(templates, 'Acme Optics', 'X1')).toBeUndefined()
    expect(templateForDevice(templates, 'tp-link', 'NC999')).toBeUndefined()
    expect(templateForDevice(templates, undefined, 'RLC-410W')).toBeUndefined()
  })
})
