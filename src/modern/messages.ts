import type { ModernRefusal, PlannedTier, TierProblem, TierProblemCode } from '../config/modernForm.js'
import type { TalkbackRoute } from '../config/talkback.js'

import { tierLabel } from './tierSource.js'

// What the log says at start-up about a camera that asks for HomeKit's newer form.

const LEFT_OUT = 'It is left out.'

const TIER_PROBLEMS: Record<TierProblemCode, (tier: string, detail?: string) => string> = {
  notObject: tier => `${tier} is not a tier. ${LEFT_OUT}`,
  streamUnknown: (tier, detail) => `${tier}: stream "${detail}" is not source or subSource. ${LEFT_OUT}`,
  streamMissing: (tier, detail) => `${tier} comes from ${detail}, which this camera does not have. ${LEFT_OUT}`,
  streamTwice: (tier, detail) => `${tier}: ${detail} already gives a tier, and a stream passed through gives one. ${LEFT_OUT}`,
  codecUnknown: (tier, detail) => `${tier}: codec "${detail}" is not hevc or h264. ${LEFT_OUT}`,
  notHevc: tier => `${tier}: its stream is H.264, and HomeKit's newer form takes H.265 only. The plugin does not convert it, which would load this computer. ${LEFT_OUT}`,
  sizeInvalid: (tier, detail) => `${tier}: ${detail} is not a width and a height in pixels. ${LEFT_OUT}`,
  fpsInvalid: (tier, detail) => `${tier}: fps "${detail}" is not a frame rate above 0 and up to 60. ${LEFT_OUT}`,
  bitrateInvalid: (tier, detail) => `${tier}: bitrate "${detail}" is not a whole number of kbit/s. ${LEFT_OUT}`,
  peakBitrateInvalid: (tier, detail) => `${tier}: peakBitrate "${detail}" is not a whole number of kbit/s, at least its bitrate. Apple's highest for its size is used.`,
  useUnknown: (tier, detail) => `${tier}: use "${detail}" is not view, record or both. It is for live view.`,
  keepRunningRecorded: tier => `${tier} is only recorded, and does not keep running for viewers: the prebuffer keeps it running.`,
  viewOnly: tier => `No tier records, and HomeKit's newer form records from one: ${tier}, the best, is for live view and recording.`,
  tooMany: tier => `${tier}: a camera offers HomeKit three tiers at most. ${LEFT_OUT}`,
}

/** What the log says about a problem with one of a camera's tiers. */
export function tierProblemMessage(problem: TierProblem): string {
  return TIER_PROBLEMS[problem.code](`Tier ${problem.index + 1} of videoConfig.tiers`, problem.detail)
}

const STANDARD = 'The camera stays in the standard form.'

const REFUSALS: Record<ModernRefusal, string> = {
  tiersMissing: 'homekitForm is modern, but videoConfig.tiers lists no tiers; the settings page fills them in from the camera\'s streams.',
  needsHevc: 'homekitForm is modern, but HomeKit\'s iOS 27 form needs H.265, and converting this camera\'s H.264 would load this computer.',
  noUsableTier: 'homekitForm is modern, but none of the tiers in videoConfig.tiers can be used.',
  noTrigger: 'homekitForm is modern, which starts recordings at a motion sensor or a doorbell: turn on motion or doorbell for this camera.',
}

/** Why a camera that asks for HomeKit's newer form stays in the standard one, as its config says. */
export function refusalMessage(refusal: ModernRefusal): string {
  return `${REFUSALS[refusal]} ${STANDARD}`
}

/** Why a camera stays in the standard form when the running HAP-NodeJS lacks the newer one. */
export function unsupportedMessage(hapVersion: string | undefined, missing: Array<string>): string {
  return `homekitForm is modern, but the HAP-NodeJS of this Homebridge${hapVersion ? `, ${hapVersion},` : ''} has no newer camera form (it lacks ${missing.join(', ')}). It needs Homebridge 2.6 or later. ${STANDARD}`
}

/** Why a camera stays in the standard form when HAP-NodeJS refuses it in the newer one. */
export function refusedByHapMessage(error: unknown): string {
  return `HAP-NodeJS refused the camera in its newer form: ${error instanceof Error ? error.message : String(error)} ${STANDARD}`
}

/** That the camera is in HomeKit's newer form, what that asks of the home, and how it talks back. */
export function inUseMessage(tiers: number, talkback: TalkbackRoute): string {
  const speaker = talkback.way === 'ffmpeg'
    ? 'Viewers talk through returnAudioTarget, one at a time.'
    : talkback.way === 'built-in'
      ? `Viewers talk through the camera's speaker (${talkback.target.type}), one at a time.`
      : 'The camera has no speaker in HomeKit, as it has no way to talk back.'
  return `In HomeKit's newer camera form, with ${tiers} ${tiers === 1 ? 'tier' : 'tiers'}. Every Apple device and home hub in the home must be on version 27 or later to use this camera. ${speaker}`
}

/** What a tier the camera offers is, for the start-up log: every tier passes a stream through. */
export function tierInUseMessage(tier: PlannedTier): string {
  return `${tierLabel(tier)}: ${tier.stream}'s H.265, passed through at ${tier.fps} fps, ${tier.bitrate} kbit/s${tier.keepRunning ? ', kept running' : ''}.`
}

/** That videoFilter changes only the snapshots of a camera whose tiers pass its video through. */
export const VIDEO_FILTER_SNAPSHOTS_ONLY = 'videoFilter applies only to snapshots in HomeKit\'s newer form: the tiers pass the camera\'s video through as it is.'
