/**
 * What has to be put right before the settings page lets the user save. Only cameras the user
 * added or changed are held to it: a camera saved as it was loaded is the plugin's business at
 * start-up, as before, and an old problem in one camera must not keep the user from saving another.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { ConfigDraft } from './patch.js'

import { cameraList, cameraState } from './patch.js'
import { checkCamera } from './validate.js'

export type SaveProblemCode = 'nameMissing' | 'nameDuplicate' | 'videoConfigMissing' | 'sourceMissing'

export interface SaveProblem {
  /** The camera's place in the draft's list. */
  index: number
  /** The camera's name as the user wrote it; empty when it has none. */
  name: string
  code: SaveProblemCode
}

function nameOf(camera: Readonly<Record<string, unknown>>): string {
  return typeof camera.name === 'string' ? camera.name.trim() : ''
}

/** The problems in the cameras the user added or changed, in the order of the list. */
export function saveProblems(draft: ConfigDraft): Array<SaveProblem> {
  const cameras = cameraList(draft)
  const changed = cameras.map((_, index) => cameraState(draft, index) !== undefined)
  const problems: Array<SaveProblem> = []
  cameras.forEach((camera, index) => {
    if (!changed[index]) {
      return
    }
    const name = nameOf(camera)
    const add = (code: SaveProblemCode): void => {
      problems.push({ index, name, code })
    }
    if (!name) {
      add('nameMissing')
    } else if (cameras.some((other, at) => at !== index && nameOf(other) === name)) {
      // HomeKit tells cameras apart by name, so a name used twice is a problem in a camera that is
      // new or renamed, whichever comes first in the list.
      add('nameDuplicate')
    }
    for (const issue of checkCamera(camera)) {
      if (issue.code === 'videoConfigMissing' || issue.code === 'sourceMissing') {
        add(issue.code)
      }
    }
  })
  return problems
}
