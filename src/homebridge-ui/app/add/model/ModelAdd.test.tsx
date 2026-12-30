// @vitest-environment happy-dom
import type { Page } from '../../editor/harness.test.helper.js'

import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { loadCatalog } from '../../catalog/load.js'
import { mountPage } from '../../editor/harness.test.helper.js'
import { addText, catalogText, editorText, englishTexts, onvifAddText, modelText as t, text } from '../../strings.js'
import { zhTW } from '../../strings.zh-TW.js'

const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }] }]

describe('adding a camera by its model', () => {
  let page: Page

  beforeAll(async () => {
    // The page fetches the catalogue when it first needs it; here it is already there.
    await loadCatalog()
  })

  afterEach(async () => page.close())

  async function search(query: string): Promise<void> {
    await page.click((page.button(text.addCamera) ?? page.button(editorText.add))!)
    await page.type(page.field(t.searchLabel), query)
  }

  const names = (): Array<string> => [...page.root.querySelectorAll('.cf-model-row .cf-model-name')].map(name => name.textContent ?? '')
  const tick = async (label: string): Promise<void> => page.click(page.root.querySelector<HTMLInputElement>(`#${CSS.escape([...page.root.querySelectorAll('label')].find(item => item.textContent === label)!.htmlFor)}`)!)
  const rows = (): Array<string> => [...page.root.querySelectorAll('.cf-model-row')].map(row => row.textContent ?? '')
  const row = (label: string): HTMLElement => [...page.root.querySelectorAll<HTMLElement>('.cf-model-row')].find(item => item.querySelector('.cf-model-name')?.textContent === label)!
  const result = (): string => page.root.querySelector('.cf-model-result')?.textContent ?? ''

  it('offers entering the address once: in the results while they are listed, as its own card otherwise', async () => {
    page = await mountPage(CONFIG)
    const card = (): Element | null => page.root.querySelector('.cf-add-route')
    await page.click(page.button(text.addCamera)!)
    expect(card()?.textContent).toContain(addText.manualTitle)
    await page.type(page.field(t.searchLabel), 'reolink 410')
    expect(card()).toBeNull()
    expect(page.root.querySelectorAll('.cf-model-more-row')).toHaveLength(2)
    expect(page.button(t.enterYourself)).toBeDefined()
    await page.type(page.field(t.searchLabel), '')
    expect(card()?.textContent).toContain(addText.manualTitle)
  })

  it('finds the model, fills in its address and adds the camera', async () => {
    page = await mountPage(CONFIG)
    await search('reolink 410')
    expect(names()).toEqual(['Reolink RLC-410', 'Reolink RLC-410W'])
    expect(rows()[1]).toContain(`RTSP \u00B7 H.264${t.trust.community(2018)}`)
    expect(page.button(t.usePattern('Reolink'))).toBeDefined()
    await page.click(row('Reolink RLC-410W'))
    expect(page.root.querySelector('h5')?.textContent).toBe('Reolink RLC-410W')
    expect(page.root.textContent).toContain(t.about.community(2018))
    await page.type(page.field(t.host), '192.168.1.30')
    await page.type(page.field(t.username), 'admin')
    await page.type(page.field(t.password), 'pa$$word')
    // What was typed stays while another camera shows, for this model alone.
    await page.click(page.button('Front Door')!)
    await search('reolink 410')
    await page.click(row('Reolink RLC-410'))
    expect(page.field(t.host).value).toBe('')
    await page.click(page.button('Front Door')!)
    await search('reolink 410')
    await page.click(row('Reolink RLC-410W'))
    expect(page.field(t.host).value).toBe('192.168.1.30')
    expect(result()).toBe('-rtsp_transport tcp -re -i rtsp://admin:\u2022\u2022\u2022\u2022\u2022\u2022@192.168.1.30:554/h264Preview_01_main')
    await page.type(page.field(addText.name), 'Backyard')
    await page.click(page.button(addText.add)!)
    expect(page.camera(1)).toEqual({
      name: 'Backyard',
      manufacturer: 'Reolink',
      model: 'RLC-410W',
      videoConfig: {
        source: '-rtsp_transport tcp -re -i rtsp://admin:pa$$word@192.168.1.30:554/h264Preview_01_main',
        stillImageSource: '-i http://192.168.1.30/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=snapshot&user=admin&password=pa$$word',
      },
      template: 'reolink/rlc-410w',
    })
  })

  it('offers the closest model for a typing mistake', async () => {
    page = await mountPage(CONFIG)
    await search('rlc41ow')
    expect(page.root.textContent).toContain(t.noMatch('rlc41ow'))
    await page.click(page.button('Reolink RLC-410W')!)
    expect(page.root.querySelector('h5')?.textContent).toBe('Reolink RLC-410W')
    await page.click(page.button(t.backToSearch)!)
    expect(page.field(t.searchLabel).value).toBe('rlc41ow')
  })

  it('lists a brand from its chip, its pattern first', async () => {
    page = await mountPage(CONFIG)
    await page.click(page.button(text.addCamera)!)
    await page.click(page.button('Hikvision')!)
    expect(page.field(t.searchLabel).value).toBe('Hikvision')
    expect(rows()[0]).toContain(`Hikvision ${t.anyModel}`)
    expect(rows()[0]).toContain(t.trust.generic)
  })

  it('makes the main and small streams from a brand\'s pattern, on the channel given', async () => {
    page = await mountPage(CONFIG)
    await search('hikvision')
    await page.click(row(`Hikvision ${t.anyModel}`))
    await page.type(page.field(t.host), 'nvr.local')
    await page.type(page.field(t.username), 'viewer')
    await page.type(page.field(t.password), 'pw')
    await page.type(page.field(t.channel), '3')
    expect(result()).toBe('-rtsp_transport tcp -i rtsp://viewer:\u2022\u2022\u2022\u2022\u2022\u2022@nvr.local:554/Streaming/Channels/301')
    await page.click(page.button(t.small)!)
    expect(result()).toBe('-rtsp_transport tcp -i rtsp://viewer:\u2022\u2022\u2022\u2022\u2022\u2022@nvr.local:554/Streaming/Channels/302')
    await page.click(page.button(t.main)!)
    await page.type(page.field(addText.name), 'Gate')
    await tick(onvifAddText.doorbell)
    await page.click(page.button(addText.add)!)
    expect(page.camera(1)).toEqual({
      name: 'Gate',
      manufacturer: 'Hikvision',
      doorbell: true,
      videoConfig: {
        source: '-rtsp_transport tcp -i rtsp://viewer:pw@nvr.local:554/Streaming/Channels/301',
        subSource: '-rtsp_transport tcp -i rtsp://viewer:pw@nvr.local:554/Streaming/Channels/302',
        stillImageSource: '-i http://viewer:pw@nvr.local/ISAPI/Streaming/channels/301/picture',
      },
      template: 'hikvision/generic',
    })
  })

  it('offers the next address pattern, and says which one shows', async () => {
    page = await mountPage(CONFIG)
    await search('reolink')
    await page.click(row(`Reolink ${t.anyModel}`))
    await page.type(page.field(t.host), 'cam.local')
    await page.click(page.button(t.tryVariant(2))!)
    expect(page.root.textContent).toContain(t.variant(2, 3))
    expect(result()).toContain('/h265Preview_01_main')
    await page.click(page.button(t.tryVariant(1))!)
    expect(result()).toContain('rtmp://cam.local/bcs/channel0_main.bcs')
    expect(page.button(t.tryVariant(0))).toBeUndefined()
  })

  it('says what is wrong with the host, and adds nothing until it is right', async () => {
    page = await mountPage(CONFIG)
    await search('dahua')
    await page.click(row(`Dahua ${t.anyModel}`))
    await page.type(page.field(t.host), 'http://192.168.1.40/')
    expect(page.root.textContent).toContain(t.hostWrong)
    await page.type(page.field(addText.name), 'Porch')
    await page.click(page.button(addText.add)!)
    expect(page.store.changed.value).toBe(false)
  })

  it('says where to find the address of a camera with no fixed one', async () => {
    page = await mountPage(CONFIG)
    await search('unifi protect')
    await page.click(row(`Ubiquiti ${t.anyModel}`))
    expect(page.root.textContent).toContain(catalogText.howTo.unifiProtect)
    await page.click(page.button(t.backToSearch)!)
    await page.type(page.field(t.searchLabel), 'mobotix')
    await page.click(row(`Mobotix ${t.anyModel}`))
    expect(page.root.textContent).toContain(t.noFixedAddress)
    await page.click(page.button(t.continueOnvif)!)
    expect(page.root.textContent).toContain(onvifAddText.steps[0])
  })
})

describe('the catalogue\'s hints and how-tos', () => {
  it('have a text in each language for every key the catalogue names', async () => {
    const { templates } = await loadCatalog()
    for (const template of templates) {
      for (const key of template.hints ?? []) {
        expect(englishTexts.catalogText.hints[key], key).toBeTruthy()
        expect(zhTW.catalogText.hints[key], key).toBeTruthy()
      }
      if (template.howTo) {
        expect(englishTexts.catalogText.howTo[template.howTo], template.howTo).toBeTruthy()
        expect(zhTW.catalogText.howTo[template.howTo], template.howTo).toBeTruthy()
      }
    }
  })
})
