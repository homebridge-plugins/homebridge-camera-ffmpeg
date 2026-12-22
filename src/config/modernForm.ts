/**
 * HomeKit's newer camera form, for iOS 27 and later, as a camera's config asks for it: which form
 * the camera takes (`homekitForm`), and the tiers it offers HomeKit (`videoConfig.tiers`), each one of
 * the camera's H.265 streams, which one FFmpeg passes through while HomeKit wants it. The form takes
 * H.265 only, and the plugin converts no video for it: converting would load the computer all day,
 * so a camera that sends only H.264 stays in the standard form.
 *
 * What the config alone decides lives here, so the plugin at start-up and the settings page judge a
 * camera alike: which tiers the plugin can produce, and why a camera that asks for the newer form
 * stays in the standard one. Whether the running Homebridge has the form is for the plugin to say.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */

/** The forms a camera can take in HomeKit: `legacy`, the standard one, or `modern`, for iOS 27. */
export const HOMEKIT_FORMS = ['legacy', 'modern'] as const
export type HomekitForm = typeof HOMEKIT_FORMS[number]

/** The streams a tier can come from: the keys of videoConfig that hold them. */
export const TIER_STREAMS = ['source', 'subSource'] as const
export type TierStreamKey = typeof TIER_STREAMS[number]

/** What a camera's stream carries, as the settings page's probe found it: only `hevc` makes a tier. */
export const TIER_CODECS = ['hevc', 'h264'] as const
export type TierCodec = typeof TIER_CODECS[number]

/** What HomeKit uses a tier for: live view, HomeKit Secure Video recording, or both. */
export const TIER_USES = ['view', 'record', 'both'] as const
export type TierUse = typeof TIER_USES[number]

/** HomeKit's quality classes, as the plugin gives them to a camera's tiers, best first. */
export type TierQuality = 'high' | 'medium' | 'low'

/** The most tiers a camera offers: Apple asks for three. */
export const MAX_TIERS = 3

/** One entry of `videoConfig.tiers`, as the settings page writes it. */
export interface TierSettings {
  /** The stream the tier comes from. */
  stream?: TierStreamKey
  /** What that stream carries: a tier is H.265 (`hevc`), passed through; one of `h264` is left out. */
  codec?: TierCodec
  /**
   * The stream's own size, in pixels, as the settings page's probe found it: the tier passes the
   * stream through, and the plugin changes neither its size nor its rate. The plugin does not probe
   * the camera at start-up, so it takes these as written.
   */
  width?: number
  height?: number
  /** The stream's own frames a second. */
  fps?: number
  /** The average bitrate HomeKit is told, in kbit/s. */
  bitrate?: number
  /** The highest bitrate HomeKit is told, in kbit/s; HomeKit's maximum for the size without it. */
  peakBitrate?: number
  /**
   * What HomeKit uses the tier for. Without it a tier is for live view; but HomeKit's newer form
   * records one tier at least, so when none says it records, the best one does, live view as well.
   */
  use?: TierUse
  /** Keeps the tier running while nobody watches, so a live view of it opens at once. */
  keepRunning?: boolean
}

/** A tier the plugin can produce, with what HomeKit is told about it. */
export interface PlannedTier {
  /** HomeKit's ID of the tier: its place in the config's list, from 1. */
  id: number
  stream: TierStreamKey
  /** How the plugin makes it: `copy`, the camera's H.265 passed through, as every tier is. */
  production: 'copy'
  width: number
  height: number
  fps: number
  bitrate: number
  peakBitrate?: number
  use: TierUse
  keepRunning: boolean
  quality: TierQuality
}

export type TierProblemCode
  = | 'notObject'
    | 'streamUnknown'
    | 'streamMissing'
    | 'streamTwice'
    | 'codecUnknown'
    | 'notHevc'
    | 'sizeInvalid'
    | 'fpsInvalid'
    | 'bitrateInvalid'
    | 'peakBitrateInvalid'
    | 'useUnknown'
    | 'keepRunningRecorded'
    | 'viewOnly'
    | 'tooMany'

/** Why a tier of the list cannot be used as it is written. */
export interface TierProblem {
  /** The tier's place in `videoConfig.tiers`, from 0. */
  index: number
  code: TierProblemCode
  /** The value the problem is about, where that helps. */
  detail?: string
  /** Whether the tier is left out; otherwise only the setting named is ignored. */
  dropped: boolean
}

/**
 * Why a camera that asks for the newer form stays in the standard one, as far as its config says:
 * it lists no tiers, its tiers are all H.264 (`needsHevc`, which the settings page also uses to
 * keep from offering the form), none of them can be produced otherwise, or it has neither a motion
 * sensor nor a doorbell, one of which HomeKit's newer form needs to start a recording.
 */
export type ModernRefusal = 'tiersMissing' | 'needsHevc' | 'noUsableTier' | 'noTrigger'

export interface ModernPlan {
  /** The tiers the plugin can produce, in the config's order. */
  tiers: Array<PlannedTier>
  problems: Array<TierProblem>
  /** Set when the camera stays in the standard form. */
  refusal?: ModernRefusal
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The form a camera takes: `modern` only when it says exactly that; anything else is the standard form. */
export function homekitFormOf(camera: unknown): HomekitForm {
  return isObject(camera) && camera.homekitForm === 'modern' ? 'modern' : 'legacy'
}

/** A number as the plugin reads one from the config: a number, or text that is one. */
function numberOf(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

function positiveInteger(value: unknown): number | undefined {
  const number = numberOf(value)
  return number !== undefined && Number.isInteger(number) && number > 0 ? number : undefined
}

/** The best tier first: the most pixels, then the higher bitrate, as HomeKit ranks them. */
function better(a: Pick<PlannedTier, 'width' | 'height' | 'bitrate'>, b: Pick<PlannedTier, 'width' | 'height' | 'bitrate'>): number {
  return (b.width * b.height - a.width * a.height) || (b.bitrate - a.bitrate)
}

const QUALITIES: Record<number, Array<TierQuality>> = {
  1: ['high'],
  2: ['high', 'low'],
  3: ['high', 'medium', 'low'],
}

/**
 * The tiers of a camera's config the plugin can produce, and why it leaves the others out. A tier
 * of H.264 is left out, since the plugin converts no video for this form.
 */
export function plannedTiers(camera: unknown): { tiers: Array<PlannedTier>, problems: Array<TierProblem> } {
  const videoConfig = isObject(camera) && isObject(camera.videoConfig) ? camera.videoConfig : {}
  const list = Array.isArray(videoConfig.tiers) ? videoConfig.tiers as Array<unknown> : []
  const problems: Array<TierProblem> = []
  const tiers: Array<Omit<PlannedTier, 'quality' | 'use'> & { use?: TierUse }> = []
  const usedStreams = new Set<string>()

  list.forEach((entry, index) => {
    const drop = (code: TierProblemCode, detail?: string): void => {
      problems.push({ index, code, detail, dropped: true })
    }
    if (!isObject(entry)) {
      drop('notObject')
      return
    }
    if (tiers.length >= MAX_TIERS) {
      drop('tooMany')
      return
    }
    const stream = entry.stream
    if (!(TIER_STREAMS as ReadonlyArray<unknown>).includes(stream)) {
      drop('streamUnknown', String(stream))
      return
    }
    const streamKey = stream as TierStreamKey
    const input = videoConfig[streamKey]
    if (typeof input !== 'string' || input.trim() === '') {
      drop('streamMissing', streamKey)
      return
    }
    if (!(TIER_CODECS as ReadonlyArray<unknown>).includes(entry.codec)) {
      drop('codecUnknown', String(entry.codec))
      return
    }
    if (entry.codec !== 'hevc') {
      drop('notHevc', String(entry.codec))
      return
    }
    const width = positiveInteger(entry.width)
    const height = positiveInteger(entry.height)
    if (width === undefined || height === undefined) {
      drop('sizeInvalid', `${String(entry.width)}x${String(entry.height)}`)
      return
    }
    const fps = numberOf(entry.fps)
    if (fps === undefined || fps <= 0 || fps > 60) {
      drop('fpsInvalid', String(entry.fps))
      return
    }
    const bitrate = positiveInteger(entry.bitrate)
    if (bitrate === undefined) {
      drop('bitrateInvalid', String(entry.bitrate))
      return
    }
    // Two tiers passed through from one stream would be the same video, from two connections to the camera.
    if (usedStreams.has(streamKey)) {
      drop('streamTwice', streamKey)
      return
    }
    let peakBitrate: number | undefined
    if (entry.peakBitrate !== undefined) {
      peakBitrate = positiveInteger(entry.peakBitrate)
      if (peakBitrate === undefined || peakBitrate < bitrate) {
        problems.push({ index, code: 'peakBitrateInvalid', detail: String(entry.peakBitrate), dropped: false })
        peakBitrate = undefined
      }
    }
    let use: TierUse | undefined
    if (entry.use !== undefined) {
      if ((TIER_USES as ReadonlyArray<unknown>).includes(entry.use)) {
        use = entry.use as TierUse
      } else {
        problems.push({ index, code: 'useUnknown', detail: String(entry.use), dropped: false })
      }
    }
    let keepRunning = entry.keepRunning === true
    if (keepRunning && use === 'record') {
      // A tier only recorded has no viewer to keep it for; the prebuffer keeps it running.
      problems.push({ index, code: 'keepRunningRecorded', dropped: false })
      keepRunning = false
    }
    usedStreams.add(streamKey)
    tiers.push({ id: index + 1, stream: streamKey, production: 'copy', width, height, fps, bitrate, ...(peakBitrate !== undefined ? { peakBitrate } : {}), use, keepRunning })
  })

  // HomeKit's newer form records from one tier at least, even while recording is off, which only
  // declines each recording. Unless a tier says it records, the best one does, as HomeKit records
  // the best it is given; the others are for live view.
  const ranked = [...tiers].sort(better)
  const recorded = tiers.some(tier => tier.use === 'both' || tier.use === 'record')
  if (!recorded && ranked[0]?.use === 'view') {
    problems.push({ index: ranked[0].id - 1, code: 'viewOnly', dropped: false })
  }
  const qualities = QUALITIES[tiers.length] ?? []
  const planned = tiers.map((tier): PlannedTier => ({
    ...tier,
    use: !recorded && tier === ranked[0] ? 'both' : tier.use ?? 'view',
    quality: qualities[ranked.indexOf(tier)],
  }))
  return { tiers: planned, problems }
}

/**
 * Whether a camera's config lets it take HomeKit's newer form, the tiers it would offer, and the
 * problems with the tiers it lists. Only for a camera that asks for the form; the running
 * Homebridge must have it too.
 */
export function modernPlan(camera: unknown): ModernPlan {
  const { tiers, problems } = plannedTiers(camera)
  const list = isObject(camera) && isObject(camera.videoConfig) && Array.isArray(camera.videoConfig.tiers) ? camera.videoConfig.tiers as Array<unknown> : []
  let refusal: ModernRefusal | undefined
  if (list.length === 0) {
    refusal = 'tiersMissing'
  } else if (tiers.length === 0 && problems.some(problem => problem.code === 'notHevc') && !list.some(entry => isObject(entry) && entry.codec === 'hevc')) {
    // The camera sends H.264 alone, as far as its tiers say; one with an H.265 tier written wrong
    // is told of that tier's problem instead.
    refusal = 'needsHevc'
  } else if (tiers.length === 0) {
    refusal = 'noUsableTier'
  } else if (!isObject(camera) || (camera.motion !== true && camera.doorbell !== true)) {
    refusal = 'noTrigger'
  }
  return { tiers, problems, refusal }
}

// What the settings page makes of the camera's streams.

/**
 * Apple's highest average bitrate for each size it lists, in kbit/s, as HAP-NodeJS 2.4 tells HomeKit
 * (its resolution classes). A size Apple does not list has none.
 */
const APPLE_MAXIMUMS: ReadonlyArray<{ kbps: number, sizes: string }> = [
  { kbps: 5000, sizes: '3840x2160 2160x3840 2880x2160 2400x3200 2880x2880 3200x2400' },
  { kbps: 3000, sizes: '2560x1440 1440x2560 2048x1536 1536x2048 1920x1920' },
  { kbps: 1800, sizes: '1920x1080 1080x1920 1600x1200 1200x1600 1440x1440' },
  { kbps: 800, sizes: '1280x720 720x1280 1440x1080 960x1280 1080x1080' },
  { kbps: 190, sizes: '640x360 360x640 640x480 480x640 480x480 480x360 427x240 320x240' },
]

/** Apple's highest average bitrate for a size, in kbit/s; undefined for a size Apple does not list. */
export function appleMaximumKbps(width: number, height: number): number | undefined {
  const size = `${width}x${height}`
  return APPLE_MAXIMUMS.find(entry => entry.sizes.split(' ').includes(size))?.kbps
}

/** An Apple Watch away from home plays a camera only when its lowest tier states this or less, in kbit/s. */
export const WATCH_AWAY_KBPS = 225

/** What the settings page's preview found in one of the camera's streams. */
export interface CheckedStream {
  /** FFmpeg's name for the video codec: `hevc`, `h264`… */
  codec: string
  width?: number
  height?: number
  fps?: number
  /**
   * In kbit/s: FFmpeg's own figure for the stream, or what the preview measured while it passed
   * the stream through. Missing until one of them is known.
   */
  bitrate?: number
}

/** A tier the page makes from a checked stream: every value the plugin needs is there. */
export type MadeTier = TierSettings & Required<Pick<TierSettings, 'stream' | 'codec' | 'width' | 'height' | 'fps' | 'bitrate'>>

/**
 * What a stream gives the newer form: a tier, or why not: it has not been checked, it is not H.265,
 * or the preview has not found its size, a frame rate HomeKit takes, or its bitrate.
 */
export type StreamTier
  = | { tier: MadeTier, skipped?: undefined }
    | { tier?: undefined, skipped: 'unchecked' | 'notHevc' | 'sizeUnknown' | 'fpsUnknown' | 'bitrateUnknown' }

function tierOf(stream: TierStreamKey, checked: CheckedStream | undefined): StreamTier {
  if (!checked) {
    return { skipped: 'unchecked' }
  }
  if (checked.codec !== 'hevc') {
    return { skipped: 'notHevc' }
  }
  const width = positiveInteger(checked.width)
  const height = positiveInteger(checked.height)
  if (width === undefined || height === undefined) {
    return { skipped: 'sizeUnknown' }
  }
  const fps = numberOf(checked.fps)
  if (fps === undefined || fps <= 0 || fps > 60) {
    return { skipped: 'fpsUnknown' }
  }
  const bitrate = numberOf(checked.bitrate)
  if (bitrate === undefined || bitrate <= 0) {
    return { skipped: 'bitrateUnknown' }
  }
  // A measured rate can have a fraction; the config takes whole kbit/s.
  return { tier: { stream, codec: 'hevc', width, height, fps, bitrate: Math.ceil(bitrate) } }
}

/**
 * The tiers the camera's checked streams make, best first, and what each stream gives. A tier is an
 * H.265 stream with the size, frame rate and bitrate the preview found, as it found them: the
 * plugin passes the stream through and does not check them. The best tier is recorded and viewed,
 * the other one viewed. A setting the page does not show, `keepRunning` or a `peakBitrate` still at
 * least the bitrate, is kept from the camera's tier of the same stream. A stream of `configured` not
 * checked keeps the camera's tier of it as it is written: the page has nothing to say about it.
 */
export function tiersFromStreams(checked: Partial<Record<TierStreamKey, CheckedStream>>, current?: unknown, configured: ReadonlyArray<TierStreamKey> = TIER_STREAMS): {
  tiers: Array<MadeTier>
  streams: Record<TierStreamKey, StreamTier>
} {
  const streams = Object.fromEntries(TIER_STREAMS.map(stream => [stream, tierOf(stream, checked[stream])])) as Record<TierStreamKey, StreamTier>
  const before = Array.isArray(current) ? current.filter(isObject) : []
  const unchecked = configured.filter(stream => streams[stream].skipped === 'unchecked')
    .flatMap(stream => before.find(entry => entry.stream === stream && tierOf(stream, entry as unknown as CheckedStream).tier) as MadeTier | undefined ?? [])
  const made = [...TIER_STREAMS.flatMap(stream => streams[stream].tier ?? []), ...unchecked].sort(better)
  const tiers = made.map((tier, place): MadeTier => {
    if (unchecked.includes(tier)) {
      return tier
    }
    const kept = before.find(entry => entry.stream === tier.stream)
    const peakBitrate = positiveInteger(kept?.peakBitrate)
    return {
      ...tier,
      use: place === 0 ? 'both' : 'view',
      ...(peakBitrate !== undefined && peakBitrate >= tier.bitrate ? { peakBitrate } : {}),
      ...(kept?.keepRunning === true ? { keepRunning: true } : {}),
    }
  })
  return { tiers, streams }
}

/** Something to know about a camera's tiers as written: it plays, but not as well as it could. */
export type TierAdvice
  /** The tier states more than Apple's highest for its size: the camera sends more than HomeKit expects. */
  = | { code: 'aboveApple', id: number, stream: TierStreamKey, bitrate: number, maximum: number }
  /** The lowest tier states more than an Apple Watch away from home plays. */
    | { code: 'watchAway', id: number, stream: TierStreamKey, bitrate: number }

/** What to know about the tiers a camera offers, as its config writes them. */
export function tierAdvice(camera: unknown): Array<TierAdvice> {
  const { tiers } = plannedTiers(camera)
  const advice: Array<TierAdvice> = []
  for (const tier of tiers) {
    const maximum = appleMaximumKbps(tier.width, tier.height)
    if (maximum !== undefined && tier.bitrate > maximum) {
      advice.push({ code: 'aboveApple', id: tier.id, stream: tier.stream, bitrate: tier.bitrate, maximum })
    }
  }
  const lowest = [...tiers].sort(better).at(-1)
  if (lowest && lowest.bitrate > WATCH_AWAY_KBPS) {
    advice.push({ code: 'watchAway', id: lowest.id, stream: lowest.stream, bitrate: lowest.bitrate })
  }
  return advice
}

/**
 * How far a tier's bitrate may be from what the preview measures before the page offers to write the
 * new figure: the measure is an average that moves with the picture, never twice the same.
 */
const BITRATE_MARGIN = 0.2

/**
 * Whether the tiers made from a camera's checked streams say something else than its own, for the
 * page to offer them. A bitrate near the one written does not, unless it settles something the page
 * says about the tiers, such as one above Apple's highest that the camera no longer sends.
 */
export function tiersDiffer(made: ReadonlyArray<MadeTier>, camera: unknown): boolean {
  const videoConfig = isObject(camera) && isObject(camera.videoConfig) ? camera.videoConfig : {}
  const current = videoConfig.tiers
  if (!Array.isArray(current) || current.length !== made.length) {
    return true
  }
  const near = made.map((tier, index): MadeTier => {
    const written = isObject(current[index]) ? numberOf(current[index].bitrate) : undefined
    return written !== undefined && Math.abs(tier.bitrate - written) <= written * BITRATE_MARGIN ? { ...tier, bitrate: written } : tier
  })
  if (!sameSettings(near, current)) {
    return true
  }
  const said = (tiers: unknown): Array<string> => tierAdvice({ videoConfig: { ...videoConfig, tiers } }).map(advice => `${advice.code} ${advice.stream}`)
  const now = said(made)
  return said(current).some(advice => !now.includes(advice))
}

/** Whether two lists of tiers have the same settings, in whatever order each tier's are written. */
function sameSettings(made: ReadonlyArray<object>, current: ReadonlyArray<unknown>): boolean {
  const sorted = (tier: unknown): unknown => isObject(tier) ? Object.entries(tier).sort(([a], [b]) => (a < b ? -1 : 1)) : tier
  return JSON.stringify(made.map(sorted)) === JSON.stringify(current.map(sorted))
}
