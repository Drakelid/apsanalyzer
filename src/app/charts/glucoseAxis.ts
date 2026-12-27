import type { TargetProfile } from '../../analysis/types'
import type { Formatter } from '../text/format'
import type { Tick } from './Plot'

const LOWEST_MGDL = 36
const HIGHEST_MGDL = 400
const HEADROOM = 40

export interface GlucoseAxis {
  readonly range: readonly [number, number]
  readonly ticks: readonly Tick[]
  readonly target: readonly [number, number]
}

/** The target limits are always marked. Higher values get a line only when they occur. */
export function glucoseAxis(targets: TargetProfile, highest: number, f: Formatter): GlucoseAxis {
  const wanted = Math.max(targets.upper + 70, highest + 10)
  const top = Math.min(HIGHEST_MGDL, wanted)
  const upperMarks = [250, 324].filter((v) => v < top - HEADROOM / 2 && v > targets.upper + HEADROOM)
  return {
    range: [LOWEST_MGDL, top],
    target: [targets.lower, targets.upper],
    ticks: [
      { value: targets.lower, label: f.value(targets.lower), isLimit: true },
      { value: targets.upper, label: f.value(targets.upper), isLimit: true },
      ...upperMarks.map((value) => ({ value, label: f.value(value) })),
    ],
  }
}

/** Round steps from zero that cover the highest value. */
export function valueTicks(highest: number, count = 3): readonly Tick[] {
  const raw = Math.max(highest, 0.1) / count
  const size = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * size).find((s) => s >= raw) ?? raw
  return Array.from({ length: count + 1 }, (_, i) => {
    const value = i * step
    return { value, label: Number(value.toFixed(2)).toString() }
  })
}
