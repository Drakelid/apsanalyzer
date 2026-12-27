import { basalBetween, type BasalSegment } from './insulin'
import type { TargetLookup } from './targets'
import { samplesBetween, type Sample } from './metrics'
import { HOUR, MINUTE, type CarbEntry, type DayNumber, type LoopStatus } from './types'
import { lastIndexAtOrBefore } from './time'

const MIN_EPISODE_MS = 15 * MINUTE
/** A longer gap means that we do not know what happened, so the episode ends there. */
export const MAX_GAP_MS = 20 * MINUTE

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
const COMPRESSION_CHANGE = 30
const COMPRESSION_WITHIN_MS = 20 * MINUTE
const LITTLE_IOB = 0.5

/** Largest fall between two readings at most 20 minutes apart. */
function steepestFall(samples: readonly Sample[]): number {
  return samples.reduce((steepest, late) => {
    const near = samples.filter((s) => s.time <= late.time && late.time - s.time <= COMPRESSION_WITHIN_MS)
    return Math.max(steepest, Math.max(...near.map((s) => s.mgdl)) - late.mgdl)
  }, 0)
}

/** The same for a rise, which is a fall seen backwards. */
const steepestRise = (samples: readonly Sample[]): number =>
  steepestFall([...samples].reverse().map((s) => ({ ...s, time: -s.time })))

export interface LowEvidence {
  readonly samples: readonly Sample[]
  readonly status: readonly LoopStatus[]
  readonly carbs: readonly CarbEntry[]
  readonly basal: readonly BasalSegment[]
}

/** Signs that the low was real: it was treated, or the loop had seen it coming, or neither is known. */
function looksReal(episode: Episode, { status, carbs, basal }: LowEvidence): boolean {
  const { start, end } = episode
  const wasTreated = carbs.some((c) => c.time >= start - 15 * MINUTE && c.time <= end + 30 * MINUTE)
  const before = basalBetween(basal, start - HOUR, start)
  if (before.coveredMs < HOUR) return true
  const wasExpected = before.scheduled > 0 && before.delivered < 0.5 * before.scheduled
  const iob = iobAt(status, start)
  return wasTreated || wasExpected || iob === null || iob > LITTLE_IOB
}

/**
 * Marks short, sharp lows at night with little active insulin, as from lying on the sensor. When in
 * doubt, a low is not marked, because calling a real one false is the worse mistake.
 */
export function markCompression(episode: Episode, evidence: LowEvidence): Episode {
  const atNight = episode.minute >= NIGHT_START_MIN || episode.minute < NIGHT_END_MIN
  if (episode.kind !== 'low' || !atNight || episode.end - episode.start > COMPRESSION_MAX_MS) {
    return episode
  }
  const { samples } = evidence
  const falling = samplesBetween(samples, episode.start - COMPRESSION_WITHIN_MS, episode.extremeTime + 1)
  const rising = samplesBetween(samples, episode.extremeTime, episode.end + COMPRESSION_WITHIN_MS)
  const isSharp = steepestFall(falling) >= COMPRESSION_CHANGE && steepestRise(rising) >= COMPRESSION_CHANGE
  return isSharp && !looksReal(episode, evidence) ? { ...episode, possibleCompression: true } : episode
}

const STATUS_VALID_MS = 15 * MINUTE

export function statusAt(status: readonly LoopStatus[], time: number): LoopStatus | null {
  const found = status[lastIndexAtOrBefore(status, time, (s) => s.time)]
  return found !== undefined && time - found.time <= STATUS_VALID_MS ? found : null
}

export function iobAt(status: readonly LoopStatus[], time: number): number | null {
  return statusAt(status, time)?.iob ?? null
}
