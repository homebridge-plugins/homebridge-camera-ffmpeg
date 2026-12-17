/**
 * Makes the page look like the Homebridge UI around it. The Homebridge UI gives the page its style
 * sheets and puts its theme on the page's body as classes: `config-ui-x-<theme>` in light mode,
 * `config-ui-x-dark-mode-<theme>` and `dark-mode` in dark mode. It changes those classes when the
 * user changes the theme, so this follows them for as long as the page is open.
 *
 * Two things come out: `data-bs-theme` on the page's root, which is how Bootstrap's own parts go
 * dark, and `--cf-accent`, the theme's colour, for the page's own parts.
 */

/** The accent of each Homebridge UI theme, for when it cannot be read from the style sheets. */
const ACCENTS: Record<string, { light: string, dark: string }> = {
  'orange': { light: '#ff9800', dark: '#ffa000' },
  'red': { light: '#f44336', dark: '#d32f2f' },
  'pink': { light: '#e91e63', dark: '#c2185b' },
  'purple': { light: '#9c27b0', dark: '#9c27b0' },
  'deep-purple': { light: '#673ab7', dark: '#673ab7' },
  'indigo': { light: '#3f51b5', dark: '#3f51b5' },
  'blue': { light: '#4949af', dark: '#2196f3' },
  'blue-grey': { light: '#607d8b', dark: '#607d8b' },
  'cyan': { light: '#00bcd4', dark: '#00838f' },
  'green': { light: '#4caf50', dark: '#388e3c' },
  'teal': { light: '#009688', dark: '#009688' },
  'grey': { light: '#9e9e9e', dark: '#9e9e9e' },
  'brown': { light: '#795548', dark: '#795548' },
}

const THEME_CLASS = /^config-ui-x-(dark-mode-)?(.+)$/

export interface HostTheme {
  dark: boolean
  /** The theme's name, such as deep-purple; undefined when the body carries none. */
  name?: string
}

/** Reads the theme from the classes the Homebridge UI put on the body. */
export function readHostTheme(body: Element): HostTheme {
  let dark = body.classList.contains('dark-mode')
  let name: string | undefined
  for (const className of body.classList) {
    const theme = THEME_CLASS.exec(className)
    if (theme) {
      dark ||= theme[1] !== undefined
      name = theme[2]
    }
  }
  return name === undefined ? { dark } : { dark, name }
}

function isColour(value: string): boolean {
  return value !== '' && value !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(value)
}

export interface ThemeFollower {
  /** Reads the theme again. The style sheets arrive after the classes, so call this once they have. */
  refresh: () => void
  stop: () => void
}

/**
 * Keeps `root` in the Homebridge UI's theme. The accent is read from a primary button, as the
 * style sheets colour it, so a theme this page has never heard of still works.
 */
export function followHostTheme(root: HTMLElement, body: HTMLElement = root.ownerDocument.body): ThemeFollower {
  const view = root.ownerDocument.defaultView
  const probe = root.ownerDocument.createElement('span')
  probe.className = 'btn btn-primary cf-accent-probe'
  probe.hidden = true
  probe.setAttribute('aria-hidden', 'true')
  root.append(probe)

  const refresh = (): void => {
    const theme = readHostTheme(body)
    root.setAttribute('data-bs-theme', theme.dark ? 'dark' : 'light')
    const painted = view?.getComputedStyle(probe).backgroundColor ?? ''
    const known = theme.name === undefined ? undefined : ACCENTS[theme.name]?.[theme.dark ? 'dark' : 'light']
    const accent = isColour(painted) ? painted : known
    if (accent) {
      root.style.setProperty('--cf-accent', accent)
    } else {
      root.style.removeProperty('--cf-accent')
    }
  }

  const Observer = view?.MutationObserver
  const observer = Observer ? new Observer(refresh) : undefined
  observer?.observe(body, { attributes: true, attributeFilter: ['class'] })
  refresh()
  return {
    refresh,
    stop: () => {
      observer?.disconnect()
      probe.remove()
    },
  }
}
