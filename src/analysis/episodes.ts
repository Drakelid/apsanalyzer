import type { TargetLookup } from './targets'
import { samplesBetween, type Sample } from './metrics'
import { HOUR, MINUTE, type DayNumber, type LoopStatus } from './types'
import { lastIndexAtOrBefore } from './time'

const MIN_EPISODE_MS = 15 * MINUTE
/** A longer gap means that we do not know what happened, so the episode ends there. */
const MAX_GAP_MS = 20 * MINUTE

export interface Episode {
  readonly kind: 'low' | 'high'
  readonly start: number
  readonly end: number
  /** Lowest value of a low, highest value of a high. */
  readonly extreme: number
  readonly extremeTime: number
  readonly day: DayNumber
  readonly minute: number
  readonly possibleCompression: boolean
}

interface Open {
  readonly first: Sample
  readonly extreme: Sample
  readonly lastOutside: Sample
  readonly backSince: Sample | null
  readonly confirmed: boolean
}

function finish(open: Open, kind: Episode['kind']): readonly Episode[] {
  if (!open.confirmed) return []
  return [
    {
      kind,
      start: open.first.time,
      end: open.backSince?.time ?? open.lastOutside.time + open.lastOutside.weightMs,
      extreme: open.extreme.mgdl,
      extremeTime: open.extreme.time,
      day: open.first.day,
      minute: open.first.minute,
      possibleCompression: false,
    },
  ]
}

function addOutside(open: Open | null, sample: Sample, kind: Episode['kind']): Open {
  const first = open?.first ?? sample
  const extreme = open?.extreme ?? sample
  const isWorse = kind === 'low' ? sample.mgdl < extreme.mgdl : sample.mgdl > extreme.mgdl
  return {
    first,
    extreme: isWorse ? sample : extreme,
    lastOutside: sample,
    backSince: null,
    confirmed:
      open?.confirmed === true || sample.time + sample.weightMs - first.time >= MIN_EPISODE_MS,
  }
}

/** Finds periods of at least 15 minutes outside the limits, ending after 15 minutes back inside. */
export function findEpisodes(
  samples: readonly Sample[],
  kind: Episode['kind'],
  lookup: TargetLookup,
): readonly Episode[] {
  const episodes: Episode[] = []
  let open: Open | null = null
  for (const [i, sample] of samples.entries()) {
    const previous = samples[i - 1]
    if (open !== null && previous !== undefined && sample.time - previous.time > MAX_GAP_MS) {
      episodes.push(...finish(open, kind))
      open = null
    }
    const targets = lookup(sample.day)
    const isOutside = kind === 'low' ? sample.mgdl < targets.lower : sample.mgdl > targets.upper
    if (isOutside) {
      open = addOutside(open, sample, kind)
      continue
    }
    if (open === null) continue
    const current: Open = open
    const backSince = current.backSince ?? sample
    const isOver = sample.time + sample.weightMs - backSince.time >= MIN_EPISODE_MS
    if (isOver) episodes.push(...finish({ ...current, backSince }, kind))
    open = isOver || !current.confirmed ? null : { ...current, backSince }
  }
  return open === null ? episodes : [...episodes, ...finish(open, kind)]
}

const NIGHT_START_MIN = 22 * 60
const NIGHT_END_MIN = 7 * 60
const COMPRESSION_MAX_MS = HOUR
const COMPRESSION_FALL = 20
const LITTLE_IOB = 0.5

/** Marks short, sharp lows at night with little active insulin, as from lying on the sensor. */
export function markCompression(
  episode: Episode,
  samples: readonly Sample[],
  status: readonly LoopStatus[],
): Episode {
  const atNight = episode.minute >= NIGHT_START_MIN || episode.minute < NIGHT_END_MIN
  if (episode.kind !== 'low' || !atNight || episode.end - episode.start > COMPRESSION_MAX_MS) {
    return episode
  }
  const before = samplesBetween(samples, episode.start - 20 * MINUTE, episode.start)
  const after = samplesBetween(samples, episode.end, episode.end + 20 * MINUTE)
  if (before.length === 0 || after.length === 0) return episode
  const fall = Math.max(...before.map((s) => s.mgdl)) - episode.extreme
  const recovery = Math.max(...after.map((s) => s.mgdl)) - episode.extreme
  const iob = iobAt(status, episode.start)
  const littleInsulin = iob === null || iob <= LITTLE_IOB
  const sharp = fall >= COMPRESSION_FALL && recovery >= COMPRESSION_FALL
  return sharp && littleInsulin ? { ...episode, possibleCompression: true } : episode
}

const STATUS_VALID_MS = 15 * MINUTE

export function statusAt(status: readonly LoopStatus[], time: number): LoopStatus | null {
  const found = status[lastIndexAtOrBefore(status, time, (s) => s.time)]
  return found !== undefined && time - found.time <= STATUS_VALID_MS ? found : null
}

export function iobAt(status: readonly LoopStatus[], time: number): number | null {
  return statusAt(status, time)?.iob ?? null
}
