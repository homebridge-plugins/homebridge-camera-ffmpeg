/**
 * Opens a camera's speaker for the built-in talk-back, by the camera's type: the ONVIF audio
 * backchannel, TP-Link's MULTITRANS or streamd, or Hikvision's ISAPI. Where it connects, and with
 * which sign-in, comes from talkbackRoute() in src/config/talkback.ts.
 */
import type { TalkbackTarget } from '../config/talkback.js'
import type { TalkbackOptions, TalkbackSink } from './sink.js'

import { openBackchannel } from '../onvif/backchannel.js'
import { openHikvisionTalkback } from './hikvision.js'
import { openMultitransTalkback, openStreamdTalkback } from './tplink.js'

/**
 * Resolves once the camera takes audio; rejects with a TalkbackFailure when it will not. The
 * TP-Link sinks connect again by themselves when the camera drops them.
 */
export function openTalkback(target: TalkbackTarget, options: TalkbackOptions = {}): Promise<TalkbackSink> {
  const given = { ...options, username: target.username, password: target.password }
  switch (target.type) {
    case 'onvif':
      return openBackchannel({ ...given, url: target.url! })
    case 'tplink':
      return openMultitransTalkback({ ...given, host: target.host, port: target.port })
    case 'tplink-streamd':
      return openStreamdTalkback({ ...given, host: target.host, port: target.port })
    case 'hikvision':
      return openHikvisionTalkback({ ...given, host: target.host, port: target.port, https: target.https, channel: target.channel })
  }
}
