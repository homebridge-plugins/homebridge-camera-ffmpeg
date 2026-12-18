import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CachedAccessoryName {
  displayName: string
}

// The main bridge's cache, and one for each child bridge, named after the bridge's user name.
const CACHE_FILE = /^cachedAccessories(?:\.[0-9A-F]{12})?$/

/**
 * The accessories Homebridge has cached for a plugin, for Homebridge UIs too old to tell the
 * settings page themselves (before 4.37). Whatever cannot be read counts as nothing cached.
 */
export async function cachedAccessories(storagePath: string | undefined, pluginName: string): Promise<Array<CachedAccessoryName>> {
  if (!storagePath) {
    return []
  }
  const folder = join(storagePath, 'accessories')
  const files = await readdir(folder).catch(() => [] as Array<string>)
  const found: Array<CachedAccessoryName> = []
  for (const file of files.filter(name => CACHE_FILE.test(name)).sort()) {
    try {
      const accessories: unknown = JSON.parse(await readFile(join(folder, file), 'utf8'))
      for (const accessory of Array.isArray(accessories) ? accessories : []) {
        if (accessory?.plugin === pluginName && typeof accessory.displayName === 'string') {
          found.push({ displayName: accessory.displayName })
        }
      }
    } catch {
      // A cache that cannot be read is Homebridge's to deal with.
    }
  }
  return found
}
