/**
 * Run before every test file: whatever FFmpeg, or stand-in for it, a file started and did not stop,
 * such as a question about its options that a stand-in never answers, is killed when the file is
 * done, before its worker exits and leaves it running with no one to stop it.
 */
import { afterAll } from 'vitest'

afterAll(async () => {
  // Imported only now, so that the file's own mocks, such as of node:child_process, apply to it.
  try {
    const { killAllFfmpeg } = await import('./ffmpegRunner.js')
    killAllFfmpeg()
  } catch {}
})
