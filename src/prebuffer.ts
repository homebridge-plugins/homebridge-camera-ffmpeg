import type { Server, Socket } from 'node:net'

import type { Logger } from './logger.js'
import type { MP4Atom, Mp4Session, PrebufferFmp4 } from './settings.js'

import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import EventEmitter from 'node:events'
import { createServer } from 'node:net'
import { env } from 'node:process'
import readline from 'node:readline'

import { listenServer, parseFragmentedMP4 } from './recordingDelegate.js'
import { defaultPrebufferDuration } from './settings.js'

// Wait this long before restarting a prebuffer that stopped, doubling after each quick failure.
export const PREBUFFER_RESTART_DELAY = 5 * 1000
export const PREBUFFER_MAX_RESTART_DELAY = 5 * 60 * 1000
// A run this long counts as healthy, so the next restart waits the shortest delay again.
const PREBUFFER_HEALTHY_RUN = 60 * 1000
// Restart the prebuffer when FFmpeg receives no frame from the camera for this long.
export const PREBUFFER_STALL_TIMEOUT = 30 * 1000
// Video waiting for a recording that cannot keep up with the camera. Past this, end the recording.
export const MAX_PENDING_RECORDING_BYTES = 32 * 1024 * 1024

export class PreBuffer {
  prebufferFmp4: Array<PrebufferFmp4> = []
  events = new EventEmitter()
  released = false
  private prebufferSession?: Mp4Session
  private starting?: Promise<Mp4Session>
  private socket?: Socket
  private watchdog?: NodeJS.Timeout
  private restartTimer?: NodeJS.Timeout
  private restartDelay = PREBUFFER_RESTART_DELAY
  private stallTimeout = PREBUFFER_STALL_TIMEOUT
  private lastFrame = 0
  private stopped = false
  private startTime = 0
  private lastData = 0
  private lastFfmpegError?: string
  ftyp?: MP4Atom
  moov?: MP4Atom
  idrInterval = 0
  prevIdr = 0

  private readonly log: Logger
  private readonly ffmpegInput: string
  private readonly cameraName: string
  private readonly ffmpegPath: string

  constructor(log: Logger, ffmpegInput: string, cameraName: string, videoProcessor: string) {
    this.log = log
    this.ffmpegInput = ffmpegInput
    this.cameraName = cameraName
    this.ffmpegPath = videoProcessor
  }

  /**
   * True while the prebuffer runs and has the camera's stream header, so a recording can use it.
   */
  get ready(): boolean {
    return !!this.prebufferSession && !!this.moov
  }

  async startPreBuffer(): Promise<Mp4Session> {
    this.stopped = false
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.prebufferSession) {
      return this.prebufferSession
    }
    // Startup and a recording request can both ask at once; start only one FFmpeg.
    if (!this.starting) {
      this.starting = this.launch().finally(() => {
        this.starting = undefined
      })
    }
    return this.starting
  }

  /**
   * Stops the prebuffer for good, for example when Homebridge shuts down.
   */
  stop(): void {
    this.stopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.prebufferSession) {
      this.end(this.prebufferSession, 'stopped')
    }
  }

  private async launch(): Promise<Mp4Session> {
    this.log.debug('start prebuffer', this.cameraName)

    const vcodec = [
      '-vcodec',
      'copy',
    ]

    let session: Mp4Session | undefined
    const fmp4OutputServer: Server = createServer((socket) => {
      fmp4OutputServer.close()
      if (!session || this.prebufferSession !== session) {
        socket.destroy()
        return
      }
      this.socket = socket
      this.readAtoms(session, socket)
    })
    const fmp4Port = await listenServer(fmp4OutputServer, this.log)

    if (this.stopped) {
      fmp4OutputServer.close()
      throw new Error('The prebuffer was stopped while it was starting.')
    }

    const ffmpegOutput = [
      '-f',
      'mp4',
      ...vcodec,
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      `tcp://127.0.0.1:${fmp4Port}`,
    ]

    // FFmpeg reports its frame count on stdout. Fragments only arrive at each keyframe, which
    // some cameras send less than once a minute, so the frame count tells whether video still flows.
    const args: Array<string> = ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1']
    args.push(...this.ffmpegInput.split(/\s+/).filter(arg => arg.length > 0))
    args.push(...ffmpegOutput)

    // Keep stderr, so the log can say why FFmpeg stopped.
    const cp = spawn(this.ffmpegPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const created: Mp4Session = { server: fmp4OutputServer, process: cp }
    session = created
    this.prebufferSession = created
    this.startTime = Date.now()
    this.lastData = this.startTime
    this.lastFrame = 0
    this.lastFfmpegError = undefined

    readline.createInterface({ input: cp.stdout!, terminal: false }).on('line', (line: string) => {
      if (line.startsWith('frame=')) {
        const frame = Number.parseInt(line.slice(6), 10)
        if (frame > this.lastFrame) {
          this.lastFrame = frame
          this.lastData = Date.now()
        }
      }
    })
    readline.createInterface({ input: cp.stderr!, terminal: false }).on('line', (line: string) => {
      if (line.trim().length > 0) {
        this.lastFfmpegError = line.trim()
      }
      this.log.debug(line, `${this.cameraName}] [Prebuffer`)
    })
    // Without this listener, a missing FFmpeg would crash Homebridge.
    cp.on('error', (error: Error) => {
      this.end(created, `FFmpeg could not be started: ${error.message}`)
    })
    // 'close' comes after stderr is read, so the last FFmpeg message is known by then.
    cp.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      this.end(created, `FFmpeg exited with code ${code} and signal ${signal}`)
    })

    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastData > this.stallTimeout) {
        this.end(created, `no video from the camera for ${this.stallTimeout / 1000} seconds`)
      }
    }, this.stallTimeout / 3)
    this.watchdog.unref()

    return created
  }

  private async readAtoms(session: Mp4Session, socket: Socket): Promise<void> {
    // The parser below reports socket errors; this listener keeps them from crashing Homebridge.
    socket.on('error', () => {})
    try {
      for await (const atom of parseFragmentedMP4(socket)) {
        if (this.prebufferSession !== session) {
          return
        }
        const now = Date.now()
        this.lastData = now
        if (!this.ftyp) {
          this.ftyp = atom
        } else if (!this.moov) {
          this.moov = atom
        } else {
          if (atom.type === 'mdat') {
            if (this.prevIdr) {
              this.idrInterval = now - this.prevIdr
            }
            this.prevIdr = now
          }

          this.prebufferFmp4.push({
            atom,
            time: now,
          })
        }

        while (this.prebufferFmp4.length && this.prebufferFmp4[0].time < now - defaultPrebufferDuration) {
          this.prebufferFmp4.shift()
        }

        this.events.emit('atom', atom)
      }
    } catch (error) {
      // FFmpeg usually exits right after its output closes. Give its exit a moment to say why,
      // and end the run here only if FFmpeg keeps running.
      const reason = `the video stream from FFmpeg ended (${(error as Error).message})`
      setTimeout(() => this.end(session, reason), 2000).unref()
    }
  }

  /**
   * Cleans up after a prebuffer run, whatever ended it, and schedules a restart unless stopped.
   */
  private end(session: Mp4Session, reason: string): void {
    if (this.prebufferSession !== session) {
      return
    }
    this.prebufferSession = undefined

    if (this.watchdog) {
      clearInterval(this.watchdog)
      this.watchdog = undefined
    }
    session.server.close()
    this.socket?.destroy()
    this.socket = undefined
    if (session.process.exitCode === null && session.process.signalCode === null) {
      session.process.kill('SIGKILL')
    }

    // The next FFmpeg run sends a new stream header.
    this.ftyp = undefined
    this.moov = undefined
    this.prebufferFmp4 = []
    this.prevIdr = 0
    this.idrInterval = 0
    // Ends the recordings reading from this run.
    this.events.emit('killed')

    if (this.stopped) {
      this.log.debug('Prebuffer stopped.', this.cameraName)
      return
    }

    if (Date.now() - this.startTime > PREBUFFER_HEALTHY_RUN) {
      this.restartDelay = PREBUFFER_RESTART_DELAY
    }
    const delay = this.restartDelay
    this.restartDelay = Math.min(this.restartDelay * 2, PREBUFFER_MAX_RESTART_DELAY)

    const detail = this.lastFfmpegError ? ` FFmpeg said: ${this.lastFfmpegError}` : ''
    this.log.warn(`The prebuffer stopped: ${reason}.${detail} Restarting it in ${delay / 1000} seconds.`, this.cameraName)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      this.startPreBuffer().catch((error: Error) => {
        this.log.error(`Could not restart the prebuffer: ${error.message}`, this.cameraName)
      })
    }, delay)
    this.restartTimer.unref()
  }

  async getVideo(requestedPrebuffer: number): Promise<Array<string>> {
    const server = createServer((socket) => {
      server.close()

      const writeAtom = (atom: MP4Atom): void => {
        socket.write(Buffer.concat([atom.header, atom.data]))
        // A recording that encodes slower than the camera sends would buffer here without limit.
        if (socket.writableLength > MAX_PENDING_RECORDING_BYTES) {
          this.log.warn('The recording cannot keep up with the camera. Ending this recording.', this.cameraName)
          // eslint-disable-next-line ts/no-use-before-define
          cleanup()
        }
      }

      let cleaned = false
      const cleanup = (): void => {
        if (cleaned) {
          return
        }
        cleaned = true
        this.log.info('prebuffer request ended', this.cameraName)
        this.events.removeListener('atom', writeAtom)
        this.events.removeListener('killed', cleanup)
        socket.removeAllListeners()
        // Errors after this point have nowhere to go.
        socket.on('error', () => {})
        socket.destroy()
      }

      this.events.once('killed', cleanup)
      socket.once('end', cleanup)
      socket.once('close', cleanup)
      socket.once('error', cleanup)

      if (this.ftyp) {
        writeAtom(this.ftyp)
      }
      if (this.moov) {
        writeAtom(this.moov)
      }
      const now = Date.now()
      let needMoof = true
      for (const prebuffer of this.prebufferFmp4) {
        if (cleaned) {
          return
        }
        if (prebuffer.time < now - requestedPrebuffer) {
          continue
        }
        if (needMoof && prebuffer.atom.type !== 'moof') {
          continue
        }
        needMoof = false
        writeAtom(prebuffer.atom)
      }

      if (!cleaned) {
        this.events.on('atom', writeAtom)
      }
    })

    setTimeout(() => server.close(), 30000).unref()

    const port = await listenServer(server, this.log)

    const ffmpegInput: Array<string> = [
      '-f',
      'mp4',
      '-i',
      `tcp://127.0.0.1:${port}`,
    ]

    return ffmpegInput
  }
}
