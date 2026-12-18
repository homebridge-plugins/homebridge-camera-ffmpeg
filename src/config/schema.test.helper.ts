// The plugin's config.schema.json as the tests read it: as JSON Schema.
import { readFileSync } from 'node:fs'

import Ajv from 'ajv'

export type Schema = Record<string, unknown>

/**
 * The plugin's schema as JSON Schema. Homebridge marks a required property with `required: true`
 * on the property itself; JSON Schema lists them on the object. A required property with a
 * default is filled in by the form, so it counts as there.
 */
export function asJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(asJsonSchema)
  }
  if (typeof node !== 'object' || node === null) {
    return node
  }
  const result: Schema = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'required' && typeof value === 'boolean') {
      continue
    }
    result[key] = key === 'properties' && typeof value === 'object' && value !== null
      ? Object.fromEntries(Object.entries(value).map(([name, property]) => [name, asJsonSchema(property)]))
      : asJsonSchema(value)
  }
  const properties = (node as Schema).properties as Record<string, Schema> | undefined
  if (properties) {
    const required = Object.entries(properties).filter(([, property]) => property.required === true && !('default' in property)).map(([name]) => name)
    if (required.length > 0) {
      result.required = required
    }
  }
  return result
}

export const schemaFile = JSON.parse(readFileSync(new URL('../../config.schema.json', import.meta.url), 'utf8')) as { pluginAlias: string, schema: Schema }

/** What the schema finds wrong with a platform block, as paths and keywords. */
export function schemaErrors(): (block: unknown) => Array<string> {
  const validate = new Ajv({ strict: false, allErrors: true }).compile(asJsonSchema({ type: 'object', properties: { platform: { type: 'string' }, ...schemaFile.schema } }) as Schema)
  return (block) => {
    validate(block)
    return (validate.errors ?? []).map(error => `${error.instancePath} ${error.keyword} ${JSON.stringify(error.params)}`)
  }
}
