/**
 * The Homebridge UI serves a plugin's page its files for this long after the last of them was
 * asked for. The page is all there by then, but not the decoders and the list of cameras, which it
 * asks for when they are first used: they no longer load until the settings are opened again.
 */
export const FILES_SERVED_MS = 30 * 60_000

/** Whether the page has been open so long that a file that did not load may be past its time. */
export function openLong(): boolean {
  return Date.now() - performance.timeOrigin >= FILES_SERVED_MS
}
