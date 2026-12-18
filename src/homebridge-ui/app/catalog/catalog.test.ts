// The camera catalogue holds no one's address, user name or password, every template becomes a
// camera the plugin accepts, and the committed file is what the build makes.
import type { Template } from './types.js'

import { describe, expect, it } from 'vitest'

import { schemaErrors, schemaFile } from '../../../config/schema.test.helper.js'
import { parseSource, parseStillImageSource } from '../../../config/sourceParser.js'
import { buildCatalog, leaksIn, privateLiterals, reportText } from './build.js'
import { catalogInputs, committedCatalog } from './catalog.test.helper.js'
import { expand, isPattern, placeholdersIn } from './expand.js'

const inputs = catalogInputs()
const committed = committedCatalog()
const { templates } = committed.catalog

/** Each address of a template, with where it is. */
function addresses(template: Template): Array<{ where: string, pattern: string }> {
  return [template, ...(template.variants ?? [])].flatMap((pattern, at) => (['source', 'subSource', 'stillImageSource'] as const)
    .filter(key => isPattern(pattern[key]))
    .map(key => ({ where: `${template.id} ${at === 0 ? '' : `variant ${at} `}${key}`, pattern: pattern[key]! })))
}

const SAMPLE = { host: 'camera.example', username: 'viewer', password: 'pa55-word', channel: '1', stream: 'abc' }

describe('the camera catalogue', () => {
  it('is what scripts/build-catalog.mjs makes from its inputs', () => {
    const { catalog, report } = buildCatalog(inputs)
    expect(`${JSON.stringify(catalog)}\n` === committed.text, 'run node scripts/build-catalog.mjs').toBe(true)
    expect(reportText(report) === committed.report, 'run node scripts/build-catalog.mjs').toBe(true)
  })

  it('stays within 150 kB, as the settings page loads it when someone searches', () => {
    expect(new TextEncoder().encode(committed.text).length).toBeLessThanOrEqual(150_000)
  })

  it('holds no address, MAC address, serial number or e-mail address', () => {
    for (const pattern of [/\b(?:\d{1,3}\.){3}\d{1,3}\b(?!\.)/, /\b(?:[\da-f]{2}[:-]){5}[\da-f]{2}\b/i, /serial/i, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i]) {
      expect(pattern.exec(committed.text)?.[0]).toBeUndefined()
    }
  })

  it('holds no host, user name, password or token written anywhere in the shared pages', () => {
    const literals = privateLiterals(inputs.pages)
    for (const value of inputs.notPrivate ?? []) {
      literals.delete(value)
    }
    expect(literals.size).toBeGreaterThan(100)
    expect(leaksIn(committed.text, literals)).toEqual([])
  })

  it('names few values as not private, each one the leak check would otherwise find', () => {
    const literals = privateLiterals(inputs.pages)
    expect(inputs.notPrivate!.length).toBeLessThanOrEqual(10)
    for (const value of inputs.notPrivate!) {
      expect(literals.has(value), value).toBe(true)
    }
  })

  it('has placeholders wherever an address takes a user name or a password', () => {
    for (const template of templates) {
      for (const { where, pattern } of addresses(template)) {
        for (const [, userInfo] of pattern.matchAll(/:\/\/([^/@\s]*)@/g)) {
          expect(userInfo, where).toMatch(/^\{username\}(?::\{password\})?$/)
        }
        // Split as finely as can be, at _ too, as in /user=x_password=y_channel=1.
        for (const [, key, value] of pattern.matchAll(/[?&/_]([a-z][\w-]*)=([^&?#/\s_]*)/gi)) {
          if (/^(?:user|username|usr|u|loginuse|http-user)$/i.test(key)) {
            expect(value, where).toBe('{username}')
          }
          if (/^(?:password|pwd|pass|passwd|psw|pw|p|loginpas|http-password)$/i.test(key)) {
            expect(value, where).toBe('{password}')
          }
          expect(key, where).not.toMatch(/^(?:token|access_token|auth|authbasic|api_?key|sid|session)$/i)
        }
      }
    }
  })

  it('makes every address into a source the settings page shows as fields', () => {
    for (const template of templates) {
      for (const { where, pattern } of addresses(template)) {
        const filled = expand(pattern, SAMPLE, template)
        expect(filled, where).toBeDefined()
        expect(filled, where).not.toMatch(/[{}]/)
        const parsed = where.endsWith('stillImageSource') ? parseStillImageSource(filled!) : parseSource(filled!)
        expect(parsed.kept, where).toBeUndefined()
      }
    }
  })

  it('makes every template into a camera config.schema.json accepts', () => {
    const errors = schemaErrors()
    for (const template of templates.filter(template => isPattern(template.source))) {
      const camera = {
        name: `${template.brand} ${template.model}`.trim(),
        videoConfig: {
          source: expand(template.source, SAMPLE, template),
          ...isPattern(template.subSource) && { subSource: expand(template.subSource, SAMPLE, template) },
          ...isPattern(template.stillImageSource) && { stillImageSource: expand(template.stillImageSource, SAMPLE, template) },
          ...template.audio !== undefined && { audio: template.audio },
          ...template.mapvideo && { mapvideo: template.mapvideo },
          ...template.mapaudio && { mapaudio: template.mapaudio },
        },
        template: template.id,
      }
      expect(errors({ platform: schemaFile.pluginAlias, cameras: [camera] }), template.id).toEqual([])
    }
  })

  it('says how to find the address of a camera with no fixed one', () => {
    for (const template of templates.filter(template => !isPattern(template.source))) {
      expect(template.source, template.id).toBe('unknown')
      expect(template.howTo ?? template.onvif, template.id).toBeDefined()
    }
  })

  it('has one template per id, with known kinds and trust, and brand patterns where they point', () => {
    const ids = templates.map(template => template.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const template of templates) {
      expect(template.id).toMatch(/^[a-z\d-]+\/[a-z\d-]+$/)
      expect(template.brand.trim()).not.toBe('')
      expect(['camera', 'doorbell', 'nvr', 'bridge']).toContain(template.kind)
      expect(['community', 'generic', 'verified']).toContain(template.trust)
      expect(template.trust === 'generic', template.id).toBe(template.id.endsWith('/generic'))
      if (template.pattern !== undefined) {
        expect(templates.find(other => other.id === template.pattern)?.trust, template.id).toBe('generic')
      }
      expect(placeholdersIn(template.source).includes('channel'), template.id).toBe(template.channel !== undefined)
    }
  })

  it('marks no template as checked by maintainers before one is checked on a real camera', () => {
    expect(templates.filter(template => template.trust === 'verified' || template.verified)).toEqual([])
  })

  it('keeps decoders of the computer a configuration ran on out of the addresses', () => {
    for (const template of templates) {
      for (const { where, pattern } of addresses(template)) {
        expect(/h264_(?:omx|mmal|v4l2m2m|vaapi|qsv|videotoolbox|nvenc)|-hwaccel/.test(pattern), where).toBe(false)
      }
    }
  })
})

describe('putting values into an address pattern', () => {
  const template = { source: '-i rtsp://{username}:{password}@{host}:{port}/live', ports: { rtsp: 8554 } }

  it('keeps what the person typed as typed, braces and dollar signs too', () => {
    expect(expand(template.source, { ...SAMPLE, password: '$&{host}$1' }, template)).toBe('-i rtsp://viewer:$&{host}$1@camera.example:8554/live')
  })

  it('leaves the user name and password out when no user name is given', () => {
    expect(expand(template.source, { ...SAMPLE, username: '', password: '' }, template)).toBe('-i rtsp://camera.example:8554/live')
  })

  it('takes the port typed for the main stream\'s protocol, and the usual port for another', () => {
    expect(expand(template.source, { ...SAMPLE, port: '10554' }, template)).toBe('-i rtsp://viewer:pa55-word@camera.example:10554/live')
    expect(expand('http://{host}:{port}/snap.jpg', { ...SAMPLE, port: '10554' }, template)).toBe('http://camera.example:80/snap.jpg')
  })

  it('expands nothing for a camera with no fixed address', () => {
    expect(expand('unknown', SAMPLE, template)).toBeUndefined()
    expect(expand('none', SAMPLE, template)).toBeUndefined()
  })
})

describe('the build', () => {
  const page = (source: string, title = 'Acme Cam 1'): { file: string, text: string } => ({
    file: 'Acme-Cam-1.md',
    text: `---\ntitle: ${title}\ndate: 2020-01-01\n---\n\`\`\`json\n${JSON.stringify({ name: 'Cam', videoConfig: { source } })}\n\`\`\`\n`,
  })
  const build = (...pages: Array<{ file: string, text: string }>): ReturnType<typeof buildCatalog> => buildCatalog({ pages, names: { brands: {}, bridges: [] } })

  it('replaces host, user name, password and port with placeholders', () => {
    const { catalog } = build(page('-rtsp_transport tcp -i rtsp://alice:s3cret@10.1.2.3:8554/cam/realmonitor?channel=2&subtype=0'))
    expect(catalog.templates[0]).toMatchObject({
      id: 'acme/cam-1',
      source: '-rtsp_transport tcp -i rtsp://{username}:{password}@{host}:{port}/cam/realmonitor?channel={channel}&subtype=0',
      ports: { rtsp: 8554 },
      channel: { default: '2', base: 1 },
    })
  })

  it('reads keys joined by _ in a path, and keeps the rest of the address', () => {
    const { catalog } = build(page('-i rtsp://10.1.2.3/user=alice_password=s3cret_channel=1_stream=0.sdp?real_stream'))
    expect(catalog.templates[0].source).toBe('-i rtsp://{host}/user={username}_password={password}_channel=1_stream=0.sdp?real_stream')
  })

  it('puts a placeholder in place of a stream id in the path', () => {
    const { catalog } = build(page('-i rtsps://10.1.2.3:7441/5a1b2c3d4e5f6a7b8c9d0e1f_0?enableSrtp'))
    expect(catalog.templates[0].source).toBe('-i rtsps://{host}:{port}/{stream}?enableSrtp')
  })

  it('skips an address that carries a token, and one with a user name where the host should be', () => {
    expect(build(page('-i http://cam.example/video.cgi?authbasic=YWxpY2U6czNjcmV0')).report.skipped[0].reason).toMatch(/authbasic/)
    expect(build(page('-i http://cam.example/video.cgi?authbasic=YWxpY2U6czNjcmV0MQ==&x=1')).report.skipped[0].reason).toMatch(/authbasic/)
    expect(build(page('-i rtsp://alice:s3cret/live')).report.skipped[0].reason).toMatch(/port that is not a number/)
  })

  it('leaves out how a camera talks back, which names its own speaker and sign-in', () => {
    const camera = { name: 'Cam', videoConfig: { source: '-i rtsp://cam.example/live', returnAudioTarget: '-f rtp rtp://cam.example:5656', talkback: { type: 'hikvision', host: 'speaker.example', password: 'talk-pass' } } }
    const { catalog, report } = build({ file: 'Acme-Cam-1.md', text: `---\ntitle: Acme Cam 1\ndate: 2020-01-01\n---\n\`\`\`json\n${JSON.stringify(camera)}\n\`\`\`\n` })
    expect(report.trimmed.map(entry => entry.key)).toEqual(['returnAudioTarget', 'talkback'])
    expect(JSON.stringify(catalog)).not.toMatch(/talkback|speaker\.example|talk-pass/)
    // What the classic form writes for a camera that does not talk back is nothing to leave out.
    const classic = { name: 'Cam', videoConfig: { source: '-i rtsp://cam.example/live', talkback: { https: false } } }
    expect(build({ file: 'Acme-Cam-1.md', text: `---\ntitle: Acme Cam 1\ndate: 2020-01-01\n---\n\`\`\`json\n${JSON.stringify(classic)}\n\`\`\`\n` }).report.trimmed).toEqual([])
  })

  it('stops when a value from the pages would reach the catalogue', () => {
    expect(() => build(page('-i rtsp://cam.example/live/alice-home'), { file: 'Note.md', text: '"username": "alice-home"' })).toThrow(/private values/)
  })
})
