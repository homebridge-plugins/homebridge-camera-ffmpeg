import type { Logging } from 'homebridge'

import { argv } from 'node:process'

import { hidePasswords } from './config/secrets.js'

// The SRTP key of a live stream, in the stream command that debug logging shows
const SRTP_KEY = /(-srtp_out_params\s+)\S+/g

/**
 * Hides passwords in camera URLs, and stream keys, before a message reaches the Homebridge log,
 * because people share their logs in public issues.
 */
export function redactCredentials(message: string): string {
  return hidePasswords(message, '***').replace(SRTP_KEY, '$1***')
}

/**
 * A message on one line, without control characters. Some of what is logged comes from the camera,
 * such as the names of its events, and must not be able to write lines of its own.
 */
export function onOneLine(message: string): string {
  // eslint-disable-next-line no-control-regex
  return message.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, ' ')
}

export class Logger {
  private readonly log: Logging
  private readonly debugMode: boolean

  constructor(log: Logging) {
    this.log = log
    this.debugMode = argv.includes('-D') || argv.includes('--debug')
  }

  private formatMessage(message: string, device?: string): string {
    let formatted = ''
    if (device) {
      formatted += `[${device}] `
    }
    formatted += message
    return redactCredentials(onOneLine(formatted))
  }

  public success(message: string, device?: string): void {
    this.log.success(this.formatMessage(message, device))
  }

  public info(message: string, device?: string): void {
    this.log.info(this.formatMessage(message, device))
  }

  public warn(message: string, device?: string): void {
    this.log.warn(this.formatMessage(message, device))
  }

  public error(message: string, device?: string): void {
    this.log.error(this.formatMessage(message, device))
  }

  public debug(message: string, device?: string, alwaysLog = false): void {
    if (this.debugMode) {
      this.log.debug(this.formatMessage(message, device))
    } else if (alwaysLog) {
      this.info(message, device)
    }
  }
}
