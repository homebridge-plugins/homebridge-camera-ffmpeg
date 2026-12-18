import { addText as t } from '../strings.js'

/** What keeps a camera from being added: its name and its stream address. */
export function addProblems(cameras: ReadonlyArray<Record<string, unknown>>, name: string, source: string | undefined): { name?: string, source?: string } {
  const trimmed = name.trim()
  const taken = cameras.some(camera => typeof camera.name === 'string' && camera.name.trim() === trimmed)
  return {
    ...(trimmed === '' ? { name: t.nameMissing } : taken ? { name: t.nameDuplicate } : {}),
    ...(source === undefined || source.trim() === '' ? { source: t.sourceMissing } : {}),
  }
}
