/**
 * The configurations users shared in docs/_configs, as test material for the config model: they are
 * the largest set of real-world camera settings the project has.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Not from import.meta.url: in a test that runs in a browser-like environment that is not a file.
const CONFIGS = join(import.meta.dirname, '../../docs/_configs')

function pages(): Array<{ file: string, text: string }> {
  return readdirSync(CONFIGS)
    .filter(file => file.endsWith('.md'))
    .sort()
    .map(file => ({ file, text: readFileSync(join(CONFIGS, file), 'utf8') }))
}

/** Every value written for a key anywhere in the pages, also in JSON that does not parse. */
export function docStrings(key: 'source' | 'subSource' | 'stillImageSource' | 'returnAudioTarget'): Array<{ file: string, value: string }> {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'g')
  const found: Array<{ file: string, value: string }> = []
  for (const { file, text } of pages()) {
    for (const match of text.matchAll(pattern)) {
      let value = match[1]
      try {
        value = JSON.parse(`"${match[1]}"`)
      } catch {
        // Keep the text as written.
      }
      found.push({ file, value })
    }
  }
  return found
}

export interface DocConfigs {
  /** Platform blocks: the ones shared as such, and one made around each camera shared on its own. */
  blocks: Array<{ file: string, block: Record<string, unknown> }>
  /** How many camera entries the blocks hold. */
  cameras: number
  /** Pages with a JSON block that does not parse. */
  unreadable: Array<string>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Every camera in the pages whose JSON parses, inside the platform block it was shared in. */
export function docConfigs(): DocConfigs {
  const result: DocConfigs = { blocks: [], cameras: 0, unreadable: [] }
  for (const { file, text } of pages()) {
    for (const match of text.matchAll(/```(?:json|JSON|js)?[^\S\n]*\n(.*?)```/gs)) {
      let parsed: unknown
      try {
        parsed = JSON.parse(match[1])
      } catch {
        result.unreadable.push(file)
        continue
      }
      if (!isObject(parsed)) {
        continue
      }
      let block: Record<string, unknown>
      if ('cameras' in parsed) {
        block = parsed
      } else if ('videoConfig' in parsed) {
        block = { platform: 'Camera-ffmpeg', cameras: [parsed] }
      } else {
        continue
      }
      result.blocks.push({ file, block })
      result.cameras += Array.isArray(block.cameras) ? block.cameras.filter(isObject).length : 0
    }
  }
  return result
}
