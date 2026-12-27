import type { Sample } from './metrics'
import { weightedPercentile, type Weighted } from './stats'
import type { DayNumber } from './types'

export const SLOT_MIN = 15
const SLOTS = (24 * 60) / SLOT_MIN
const MIN_DAYS = 5
const FULL_DAYS = 14
const MIN_DAYS_PER_SLOT = 3
const MIN_DAYS_OUTER = 10

export interface AgpSlot {
  readonly startMin: number
  readonly days: number
  readonly p5: number | null
  readonly p25: number | null
  readonly p50: number | null
  readonly p75: number | null
  readonly p95: number | null
}

export interface Agp {
  /** 'tooLittle' means that daily profiles should be shown instead. */
  readonly status: 'tooLittle' | 'preliminary' | 'full'
  readonly days: number
  readonly slots: readonly AgpSlot[]
}

function groupByDay(samples: readonly Sample[]): ReadonlyMap<DayNumber, readonly number[]> {
  const groups = new Map<DayNumber, number[]>()
  for (const sample of samples) {
    const values = groups.get(sample.day)
    if (values === undefined) groups.set(sample.day, [sample.mgdl])
    else values.push(sample.mgdl)
  }
  return groups
}

function computeSlot(index: number, samples: readonly Sample[]): AgpSlot {
  const byDay = groupByDay(samples)
  // Every day counts the same, whether its sensor reports each minute or every five minutes.
  const weighted: Weighted[] = [...byDay.values()].flatMap((values) =>
    values.map((value) => ({ value, weight: 1 / values.length })),
  )
  const days = byDay.size
  const at = (p: number, needed: number): number | null =>
    days >= needed ? weightedPercentile(weighted, p) : null
  return {
    startMin: index * SLOT_MIN,
    days,
    p5: at(5, MIN_DAYS_OUTER),
    p25: at(25, MIN_DAYS_PER_SLOT),
    p50: at(50, MIN_DAYS_PER_SLOT),
    p75: at(75, MIN_DAYS_PER_SLOT),
    p95: at(95, MIN_DAYS_OUTER),
  }
}

export function computeAgp(samples: readonly Sample[]): Agp {
  const bySlot: Sample[][] = Array.from({ length: SLOTS }, () => [])
  for (const sample of samples) bySlot[Math.floor(sample.minute / SLOT_MIN)]!.push(sample)
  const days = new Set(samples.map((s) => s.day)).size
  return {
    status: days < MIN_DAYS ? 'tooLittle' : days < FULL_DAYS ? 'preliminary' : 'full',
    days,
    slots: bySlot.map((group, index) => computeSlot(index, group)),
  }
}

type Curve = 'p5' | 'p25' | 'p50' | 'p75' | 'p95'

/** Light smoothing for drawing only. Slots without data stay empty. */
export function smoothCurve(slots: readonly AgpSlot[], curve: Curve): readonly (number | null)[] {
  return slots.map((slot, i) => {
    const value = slot[curve]
    if (value === null) return null
    const before = slots[(i - 1 + slots.length) % slots.length]![curve] ?? value
    const after = slots[(i + 1) % slots.length]![curve] ?? value
    return 0.25 * before + 0.5 * value + 0.25 * after
  })
}
