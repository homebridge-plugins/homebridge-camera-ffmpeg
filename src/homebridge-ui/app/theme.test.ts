// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { followHostTheme, readHostTheme } from './theme.js'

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
