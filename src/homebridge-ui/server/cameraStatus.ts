import type { CameraStatusAnswer } from '../protocol.js'

import { readCameraStatus } from '../../cameraStatus.js'

/** How each camera is doing, as the plugin that runs now last wrote it. */
export async function cameraStatusAnswer(storagePath: string | undefined): Promise<CameraStatusAnswer> {
  const file = storagePath ? await readCameraStatus(storagePath) : undefined
  return file ? { status: { startedAt: file.startedAt, cameras: file.cameras } } : {}
}
