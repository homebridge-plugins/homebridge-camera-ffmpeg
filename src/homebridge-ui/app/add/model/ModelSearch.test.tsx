// @vitest-environment happy-dom
import type { Page } from '../../editor/harness.test.helper.js'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountPage } from '../../editor/harness.test.helper.js'
import { FILES_SERVED_MS } from '../../openLong.js'
import { modelText as t, text } from '../../strings.js'

vi.mock('../../catalog/load.js', async original => ({ ...await original<object>(), useCatalog: () => 'failed' }))

describe('the search for a camera\'s model, when its list does not load', () => {
  let page: Page

  afterEach(async () => {
    vi.restoreAllMocks()
    await page.close()
  })

  it.each([
    ['says so', 1000, t.loadFailed],
    ['says to open the settings again once the page has been open too long', FILES_SERVED_MS, t.loadFailedLong],
  ])('%s', async (_, open, expected) => {
    page = await mountPage([])
    vi.spyOn(Date, 'now').mockReturnValue(performance.timeOrigin + open)
    await page.click(page.button(text.addCamera)!)
    expect(page.root.querySelector('[role="alert"]')?.textContent).toBe(expected)
  })
})
