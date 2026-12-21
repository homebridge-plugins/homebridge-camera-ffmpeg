/**
 * Makes the page look like the Homebridge UI around it. The Homebridge UI gives the page its style
 * sheets and puts its theme on the page's body as classes: `config-ui-x-<theme>` in light mode,
 * `config-ui-x-dark-mode-<theme>` and `dark-mode` in dark mode. It changes those classes when the
 * user changes the theme, so this follows them for as long as the page is open.
 *
 * What comes out is `data-bs-theme` on the page's root, which is how Bootstrap's own parts go dark,
 * and the theme's colour for the page's own parts: `--cf-accent` as the theme has it, with
 * `--cf-accent-rgb` for see-through uses, `--cf-accent-text` for text and outlines, which is the
 * accent made darker (or lighter in dark mode) until it reads at 4.5:1 on the page's backgrounds,
 * and `--cf-on-accent`, black or white, for text on the accent.
 */

/** The accent of each Homebridge UI theme, for when it cannot be read from the style sheets. */
export const ACCENTS: Record<string, { light: string, dark: string }> = {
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

type Rgb = readonly [number, number, number]

const WHITE: Rgb = [255, 255, 255]
const BLACK: Rgb = [0, 0, 0]

/** Reads `#rgb`, `#rrggbb` and the `rgb()` / `rgba()` a style sheet reports; undefined for anything else or see-through. */
export function parseColour(value: string): Rgb | undefined {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim())
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map(digit => digit + digit) : hex[1].match(/../g)!
    return [Number.parseInt(digits[0], 16), Number.parseInt(digits[1], 16), Number.parseInt(digits[2], 16)]
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value.trim())
  if (!rgb || (rgb[4] !== undefined && Number.parseFloat(rgb[4]) === 0)) {
    return undefined
  }
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
}

function luminance([red, green, blue]: Rgb): number {
  const linear = (channel: number): number => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

/** The contrast ratio of two colours, from 1 to 21, as WCAG counts it. */
export function contrast(one: Rgb, other: Rgb): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a)
  return (light + 0.05) / (dark + 0.05)
}

/** `share` of `one` and the rest of `other`, as CSS `color-mix(in srgb, …)` would mix them. */
function mix(one: Rgb, other: Rgb, share: number): Rgb {
  return [0, 1, 2].map(at => Math.round(one[at] * share + other[at] * (1 - share))) as unknown as Rgb
}

/** The ratio text needs to be read easily, as WCAG asks of normal-sized text. */
export const TEXT_CONTRAST = 4.5

/**
 * What the accent's text and outlines sit on: the card and the panel, and the accent's own tint
 * (up to 14 %) over the lighter of them.
 */
function backgroundsFor(accent: Rgb, dark: boolean): Array<Rgb> {
  const [card, panel]: [Rgb, Rgb] = dark ? [[0x33, 0x33, 0x33], [0x2B, 0x2B, 0x2B]] : [WHITE, [0xEF, 0xEF, 0xEF]]
  return [card, panel, mix(accent, dark ? card : WHITE, 0.14)]
}

export interface AccentColours {
  /** The accent as `r, g, b`, for `rgba(var(--cf-accent-rgb), …)`. */
  rgb: string
  /** The accent, as dark (or light) as it has to be to read as text on the page. */
  text: string
  /** Black or white, whichever reads better on the accent. */
  on: string
}

/** Works out the colours the page draws from a theme's accent. */
export function accentColours(accent: Rgb, dark: boolean): AccentColours {
  const backgrounds = backgroundsFor(accent, dark)
  const towards = dark ? WHITE : BLACK
  let text = accent
  for (let step = 1; step <= 20 && backgrounds.some(background => contrast(text, background) < TEXT_CONTRAST); step++) {
    text = mix(accent, towards, 1 - step / 20)
  }
  const css = ([red, green, blue]: Rgb): string => `rgb(${red}, ${green}, ${blue})`
  return {
    rgb: accent.join(', '),
    text: css(text),
    on: contrast(accent, WHITE) >= contrast(accent, BLACK) ? '#ffffff' : '#000000',
  }
}

const ACCENT_PROPERTIES = ['--cf-accent', '--cf-accent-rgb', '--cf-accent-text', '--cf-on-accent']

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
    const accent = parseColour(painted) ? painted : known
    const rgb = accent === undefined ? undefined : parseColour(accent)
    if (accent && rgb) {
      const colours = accentColours(rgb, theme.dark)
      root.style.setProperty('--cf-accent', accent)
      root.style.setProperty('--cf-accent-rgb', colours.rgb)
      root.style.setProperty('--cf-accent-text', colours.text)
      root.style.setProperty('--cf-on-accent', colours.on)
    } else {
      ACCENT_PROPERTIES.forEach(property => root.style.removeProperty(property))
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
