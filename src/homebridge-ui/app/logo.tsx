import type { JSX } from 'preact'

/** Beside index.html in the Homebridge UI ('./'), at the server's root in development ('/'). */
const LOGO_URL = `${import.meta.env.BASE_URL}logo.svg`

/**
 * The project's logo, in full colour, which reads as it is on light and dark themes. It stands
 * beside words that say the same, so screen readers skip it. It is never shown under 24 px, and
 * where it stands keeps a quarter of its width clear on every side (app.css).
 */
export function Logo({ size }: { size: number }): JSX.Element {
  const shown = Math.max(24, size)
  return <img class="cf-logo" src={LOGO_URL} alt="" width={shown} height={shown} />
}
