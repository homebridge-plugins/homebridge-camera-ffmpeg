import type { Logging } from 'homebridge'

import { argv } from 'node:process'

// The password in a URL's user info: rtsp://user:password@host. Like FFmpeg, take the
// last @ before the path as the end of the user info, so a password may contain @.
const URL_PASSWORD = /(\b[a-z][\w+.-]*:\/\/[^\s:/?#]*:)[^\s/?#]+@/gi
// Password-like query parameters some cameras use: ?user=admin&pwd=secret
const QUERY_PASSWORD = /([?&;](?:password|passwd|pwd|pass|pw|loginpas|token)=)[^\s&;'"]+/gi

/**
 * Hides passwords in camera URLs before a message reaches the Homebridge log,
 * because people share their logs in public issues.
 */
export function redactCredentials(message: string): string {
  return message.replace(URL_PASSWORD, '$1***@').replace(QUERY_PASSWORD, '$1***')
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
    return redactCredentials(formatted)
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
