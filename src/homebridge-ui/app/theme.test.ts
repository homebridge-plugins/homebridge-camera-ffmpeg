// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { accentColours, ACCENTS, contrast, followHostTheme, parseColour, readHostTheme, TEXT_CONTRAST } from './theme.js'

// What the Homebridge UI's style sheets do to a primary button, for two of its themes.
const HOST_STYLES = `
  .config-ui-x-deep-purple .btn-primary { background-color: rgb(103, 58, 183); }
  .config-ui-x-dark-mode-orange .btn-primary { background-color: rgb(255, 160, 0); }
`

const changesSeen = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

describe('the Homebridge UI theme', () => {
  let root: HTMLElement
  let stop: () => void = () => {}

  beforeEach(() => {
    document.head.innerHTML = `<style>${HOST_STYLES}</style>`
    document.body.className = ''
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
  })

  afterEach(() => stop())

  it('is read from the classes on the body', () => {
    document.body.className = 'config-ui-x-deep-purple modal-content'
    expect(readHostTheme(document.body)).toEqual({ dark: false, name: 'deep-purple' })
    document.body.className = 'config-ui-x-dark-mode-blue-grey modal-content dark-mode'
    expect(readHostTheme(document.body)).toEqual({ dark: true, name: 'blue-grey' })
    document.body.className = 'config-ui-x-dark-mode-teal'
    expect(readHostTheme(document.body)).toEqual({ dark: true, name: 'teal' })
    document.body.className = 'modal-content'
    expect(readHostTheme(document.body)).toEqual({ dark: false })
  })

  it('sets light or dark and the accent on the page', () => {
    document.body.className = 'config-ui-x-deep-purple modal-content'
    stop = followHostTheme(root).stop
    expect(root.getAttribute('data-bs-theme')).toBe('light')
    expect(root.style.getPropertyValue('--cf-accent')).toBe('rgb(103, 58, 183)')
    expect(root.style.getPropertyValue('--cf-accent-rgb')).toBe('103, 58, 183')
    expect(root.style.getPropertyValue('--cf-accent-text')).toBe('rgb(103, 58, 183)')
    expect(root.style.getPropertyValue('--cf-on-accent')).toBe('#ffffff')
  })

  it('makes a light accent darker for text, and puts black on it', async () => {
    document.head.innerHTML = ''
    document.body.className = 'config-ui-x-orange'
    stop = followHostTheme(root).stop
    expect(root.style.getPropertyValue('--cf-accent')).toBe('#ff9800')
    expect(root.style.getPropertyValue('--cf-accent-text')).not.toBe('rgb(255, 152, 0)')
    expect(root.style.getPropertyValue('--cf-on-accent')).toBe('#000000')
    document.body.className = 'config-ui-x-some-new-theme'
    await changesSeen()
    for (const property of ['--cf-accent', '--cf-accent-rgb', '--cf-accent-text', '--cf-on-accent']) {
      expect(root.style.getPropertyValue(property), property).toBe('')
    }
  })

  it('follows the body when the user changes the theme', async () => {
    document.body.className = 'config-ui-x-deep-purple modal-content'
    stop = followHostTheme(root).stop

    document.body.classList.remove('config-ui-x-deep-purple')
    document.body.classList.add('config-ui-x-dark-mode-orange', 'dark-mode')
    await changesSeen()
    expect(root.getAttribute('data-bs-theme')).toBe('dark')
    expect(root.style.getPropertyValue('--cf-accent')).toBe('rgb(255, 160, 0)')

    document.body.className = 'config-ui-x-deep-purple modal-content'
    await changesSeen()
    expect(root.getAttribute('data-bs-theme')).toBe('light')
    expect(root.style.getPropertyValue('--cf-accent')).toBe('rgb(103, 58, 183)')
  })

  it('picks up classes the Homebridge UI adds after the page has started', async () => {
    stop = followHostTheme(root).stop
    expect(root.getAttribute('data-bs-theme')).toBe('light')
    expect(root.style.getPropertyValue('--cf-accent')).toBe('')

    document.body.classList.add('config-ui-x-dark-mode-orange')
    document.body.classList.add('modal-content')
    document.body.classList.add('dark-mode')
    await changesSeen()
    expect(root.getAttribute('data-bs-theme')).toBe('dark')
    expect(root.style.getPropertyValue('--cf-accent')).toBe('rgb(255, 160, 0)')
  })

  it('knows the themes\' colours when the style sheets do not say', async () => {
    document.head.innerHTML = ''
    document.body.className = 'config-ui-x-cyan'
    const follower = followHostTheme(root)
    stop = follower.stop
    expect(root.style.getPropertyValue('--cf-accent')).toBe('#00bcd4')
    document.body.className = 'config-ui-x-dark-mode-cyan dark-mode'
    await changesSeen()
    expect(root.style.getPropertyValue('--cf-accent')).toBe('#00838f')
    document.body.className = 'config-ui-x-some-new-theme'
    await changesSeen()
    expect(root.style.getPropertyValue('--cf-accent')).toBe('')

    // The style sheets arrive after the classes.
    document.head.innerHTML = '<style>.config-ui-x-some-new-theme .btn-primary { background-color: rgb(1, 2, 3); }</style>'
    follower.refresh()
    expect(root.style.getPropertyValue('--cf-accent')).toBe('rgb(1, 2, 3)')
  })

  it('stops following', async () => {
    document.body.className = 'config-ui-x-deep-purple'
    followHostTheme(root).stop()
    document.body.className = 'config-ui-x-dark-mode-orange dark-mode'
    await changesSeen()
    expect(root.getAttribute('data-bs-theme')).toBe('light')
    expect(root.querySelector('.cf-accent-probe')).toBeNull()
  })
})

describe('the theme\'s colours', () => {
  it('reads the colours a style sheet gives', () => {
    expect(parseColour('#ff9800')).toEqual([255, 152, 0])
    expect(parseColour('#FFF')).toEqual([255, 255, 255])
    expect(parseColour('rgb(103, 58, 183)')).toEqual([103, 58, 183])
    expect(parseColour('rgba(103, 58, 183, 0.5)')).toEqual([103, 58, 183])
    expect(parseColour('rgb(103 58 183 / 50%)')).toEqual([103, 58, 183])
    expect(parseColour('rgba(0, 0, 0, 0)')).toBeUndefined()
    expect(parseColour('transparent')).toBeUndefined()
    expect(parseColour('')).toBeUndefined()
  })

  it('counts contrast as WCAG does', () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrast([255, 255, 255], [255, 255, 255])).toBe(1)
    expect(contrast([0x76, 0x76, 0x76], [255, 255, 255])).toBeCloseTo(4.54, 2)
  })

  // Text in the accent sits on the card and the panel, and on the accent's own light tint.
  const BACKGROUNDS = { light: ['#ffffff', '#efefef'], dark: ['#333333', '#2b2b2b', '#242424'] }

  it.each(Object.entries(ACCENTS).flatMap(([name, accents]) => (['light', 'dark'] as const).map(mode => [name, mode, accents[mode]] as const)))(
    'reads at 4.5:1 in %s, %s',
    (_name, mode, accent) => {
      const colours = accentColours(parseColour(accent)!, mode === 'dark')
      const text = parseColour(colours.text)!
      for (const background of BACKGROUNDS[mode]) {
        expect(contrast(text, parseColour(background)!), `${colours.text} on ${background}`).toBeGreaterThanOrEqual(TEXT_CONTRAST)
      }
      expect(contrast(parseColour(colours.on)!, parseColour(accent)!)).toBeGreaterThanOrEqual(TEXT_CONTRAST)
      expect(colours.rgb).toBe(parseColour(accent)!.join(', '))
    },
  )

  it('keeps an accent that reads already as it is', () => {
    expect(accentColours([103, 58, 183], false).text).toBe('rgb(103, 58, 183)')
  })
})

// Read from disk: the page's style sheet is not loaded here.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'app.css'), 'utf8')
function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`)
  return at === -1 ? '' : css.slice(at, css.indexOf('}', at))
}

describe('the blue Bootstrap brings', () => {
  it('gives way to the theme on checked and focused controls, and on the browser\'s own', () => {
    expect(rule('.cf-app .form-check-input[type="checkbox"]:indeterminate')).toContain('background-color: var(--cf-accent)')
    expect(css).toMatch(/\.cf-app \.form-check-input:checked,\s*\.cf-app \.form-check-input\[type="checkbox"\]:indeterminate \{/)
    expect(rule('.cf-app .form-check-input:focus')).toContain('rgba(var(--cf-accent-rgb), 0.25)')
    expect(rule('.cf-app[data-bs-theme]')).toContain('accent-color: var(--cf-accent)')
    expect(rule('.cf-app[data-bs-theme]')).toContain('--bs-focus-ring-color: rgba(var(--cf-accent-rgb), 0.25)')
  })

  it('gives way to the theme\'s ring on every button that has keyboard focus', () => {
    const ring = css.slice(css.indexOf('.cf-app .btn:focus-visible,'), css.indexOf('}', css.indexOf('.cf-app .btn:focus-visible,')))
    expect(ring).toContain('.cf-app .btn-check:focus-visible + .btn')
    expect(ring).toContain('button:not(.btn)')
    expect(ring).toContain('outline: 2px solid var(--cf-accent-text)')
    expect(ring).toContain('box-shadow: none')
  })

  it('is written nowhere in the page\'s own styles', () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#0d6efd|#86b7fe|13,\s*110,\s*253|49,\s*132,\s*253/i)
  })
})

describe('a line of information', () => {
  it('keeps only the label of a result on one line: a sentence wraps, also on a phone', () => {
    expect(rule('.cf-info-line:has(> .cf-result) > span:first-child')).toContain('flex-shrink: 0')
    expect([...css.matchAll(/([^{}]*\.cf-info-line[^{}]*)\{[^}]*flex-shrink: 0/g)].map(match => match[1]!.trim())).toHaveLength(1)
  })
})
