import type { ChildProcess } from 'node:child_process'
import type { Readable } from 'node:stream'

import { spawn } from 'node:child_process'
import os from 'node:os'
import process, { env } from 'node:process'
import readline from 'node:readline'

/** How long a process gets to stop on its own before it is killed. */
export const FFMPEG_STOP_GRACE = 2 * 1000

export interface FfmpegRunOptions {
  /** The FFmpeg to run. */
  path: string
  /** The arguments, one per element: no shell is involved. */
  args: Array<string>
  /** Whether FFmpeg reads from a pipe on stdin. Default: yes. */
  stdin?: boolean
  /** Whether stdout is a pipe the caller reads. Default: yes. */
  stdout?: boolean
  /**
   * Whether stop() asks FFmpeg to quit with "q" on stdin. Default: yes. Turn it off when stdin
   * carries media, where the "q" would land in the input; SIGTERM is used instead.
   */
  quitOnStdin?: boolean
  /** Called with each line FFmpeg writes on stderr. */
  onStderrLine?: (line: string) => void
  /** How many more pipes FFmpeg gets after stderr, as fd 3, 4…, for outputs such as `pipe:3`. */
  extraPipes?: number
}

export interface FfmpegExit {
  code: number | null
  signal: NodeJS.Signals | null
  /** Set when FFmpeg could not be started at all, such as a wrong path. */
  error?: Error
}

const running = new Set<FfmpegRun>()
/** Short runs of FFmpeg that do not go through FfmpegRun, such as the questions about its options. */
const questions = new Set<ChildProcess>()

/**
 * Counts a short run of FFmpeg, such as a question about its options, among those killed when
 * Homebridge shuts down or this process exits: one that does not answer would otherwise outlive it.
 */
export function trackFfmpegQuestion(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return
  }
  questions.add(child)
  const forget = (): void => {
    questions.delete(child)
  }
  child.once('exit', forget)
  child.once('error', forget)
}

function killQuestions(): void {
  for (const child of questions) {
    child.kill('SIGKILL')
  }
  questions.clear()
}

/**
 * One FFmpeg process. Every place that runs FFmpeg goes through this, so they all start it the same
 * way, survive a closed stdin, stop it the same way, and are all stopped when Homebridge shuts down.
 */
export class FfmpegRun {
  readonly process: ChildProcess
  /** Settles once FFmpeg has exited and its output is closed. Never rejects. */
  readonly exited: Promise<FfmpegExit>
  private stopTimer?: NodeJS.Timeout
  private done = false
  private stopRequested = false
  private readonly quitOnStdin: boolean

  constructor(options: FfmpegRunOptions) {
    this.quitOnStdin = options.quitOnStdin !== false
    this.process = spawn(options.path, options.args, {
      env,
      stdio: [
        options.stdin === false ? 'ignore' : 'pipe',
        options.stdout === false ? 'ignore' : 'pipe',
        'pipe',
        ...Array.from({ length: options.extraPipes ?? 0 }, () => 'pipe' as const),
      ],
    })
    running.add(this)
    // Writing to FFmpeg after it exits fails with EPIPE. Without this listener, that would crash Homebridge.
    this.process.stdin?.on('error', () => {})
    if (options.onStderrLine) {
      // Line by line, so that credentials in a URL are never split across two log lines.
      readline.createInterface({ input: this.process.stderr!, terminal: false }).on('line', options.onStderrLine)
    }
    let error: Error | undefined
    this.exited = new Promise((resolve) => {
      // A process that cannot start emits 'error' and then 'close'.
      this.process.on('error', (spawnError: Error) => {
        error = spawnError
      })
      this.process.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        this.done = true
        running.delete(this)
        clearTimeout(this.stopTimer)
        resolve({ code, signal, error })
      })
    })
  }

  /** One of the extra pipes, by its file descriptor: 3 for `pipe:3`. */
  pipe(fd: number): Readable | undefined {
    return fd > 2 ? (this.process.stdio[fd] as Readable | null | undefined) ?? undefined : undefined
  }

  /** Whether FFmpeg is still running. */
  get running(): boolean {
    return !this.done && (this.process.exitCode ?? null) === null && (this.process.signalCode ?? null) === null
  }

  /** Whether stop() or kill() was called, so an exit is expected. */
  get stopping(): boolean {
    return this.stopRequested
  }

  /**
   * Asks FFmpeg to finish, with "q" on stdin when it reads stdin, or else SIGTERM, and kills it if it
   * is still running after the grace period.
   */
  stop(grace = FFMPEG_STOP_GRACE): void {
    this.stopRequested = true
    if (!this.running || this.stopTimer) {
      return
    }
    if (this.quitOnStdin && this.process.stdin?.writable) {
      this.process.stdin.write(`q${os.EOL}`)
    } else {
      this.process.kill('SIGTERM')
    }
    this.stopTimer = setTimeout(() => {
      if (this.running) {
        this.process.kill('SIGKILL')
      }
    }, grace)
    this.stopTimer.unref()
  }

  /** Kills FFmpeg at once. */
  kill(): void {
    this.stopRequested = true
    if (this.running) {
      this.process.kill('SIGKILL')
    }
  }
}

/** Stops every FFmpeg that is still running, when Homebridge shuts down. */
export function stopAllFfmpeg(): void {
  for (const run of running) {
    run.stop()
  }
  // A question has nothing to finish.
  killQuestions()
}

/**
 * Kills every FFmpeg that is still running, at once: for a process that is about to exit, which
 * would not be there to kill one that ignored a request to stop.
 */
export function killAllFfmpeg(): void {
  for (const run of running) {
    run.kill()
  }
  killQuestions()
}

let killingAtExit = false

/**
 * Kills every FFmpeg still running when this process exits. At shutdown each FFmpeg is asked to
 * stop and killed two seconds later if it has not, but a child bridge exits as soon as its
 * teardown is done, before that. An FFmpeg that does not read its "q", such as one still
 * connecting to the camera, would then outlive Homebridge. Set up once, however often it is called.
 */
export function killFfmpegAtExit(): void {
  if (!killingAtExit) {
    killingAtExit = true
    process.once('exit', killAllFfmpeg)
  }
}

/** The number of FFmpeg processes running, for tests. */
export function runningFfmpegCount(): number {
  return running.size
}
