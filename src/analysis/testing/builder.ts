import { seededRandom } from '../stats'
import {
  DAY,
  DEFAULT_BLOCK_STARTS,
  DEFAULT_MEAL_STARTS,
  HOUR,
  MINUTE,
  type AnalysisInput,
  type Bolus,
  type CarbEntry,
  type GlucoseReading,
  type LoopStatus,
  type ProfileSegment,
  type TempBasal,
} from '../types'

/** 2026-03-02, a Monday. */
export const FIRST_DAY = 20514

export function at(day: number, hour: number, minute = 0): number {
  return (FIRST_DAY + day) * DAY + hour * HOUR + minute * MINUTE
}

export const PROFILE: ProfileSegment = {
  start: at(-60, 0),
  name: 'Test',
  basal: [{ startMin: 0, value: 1 }],
  isf: [{ startMin: 0, value: 50 }],
  carbRatio: [{ startMin: 0, value: 10 }],
  isTemporary: false,
}

/** Readings every `step` minutes from a function of day and minute. Return null for a gap. */
export function glucose(
  days: number,
  value: (day: number, minute: number) => number | null,
  step = 5,
  firstDay = 0,
): readonly GlucoseReading[] {
  const readings: GlucoseReading[] = []
  for (let day = firstDay; day < days; day++) {
    for (let minute = 0; minute < 1440; minute += step) {
      const mgdl = value(day, minute)
      if (mgdl !== null) readings.push({ time: at(day, 0, minute), mgdl })
    }
  }
  return readings
}

export function loopStatus(days: number, firstDay = 0): readonly LoopStatus[] {
  return Array.from({ length: (days - firstDay) * 288 }, (_, i) => ({
    time: at(firstDay, 0, i * 5),
    iob: 0.2,
    cob: 0,
  }))
}

export function input(days: number, overrides: Partial<AnalysisInput> = {}): AnalysisInput {
  return {
    period: { startDay: FIRST_DAY + Math.max(0, days - 14), endDay: FIRST_DAY + days - 1 },
    asOf: at(days, 0),
    offsets: [{ from: 0, offsetMin: 0 }],
    glucose: glucose(days, () => 120),
    boluses: [],
    carbs: [],
    tempBasals: [],
    profiles: [PROFILE],
    loopModes: [],
    loopStatus: loopStatus(days),
    events: [],
    tempTargets: [],
    targets: [],
    context: [],
    tags: [],
    absorptionHours: 4,
    mealStarts: DEFAULT_MEAL_STARTS,
    blockStarts: DEFAULT_BLOCK_STARTS,
    ...overrides,
  }
}

export const range = (n: number): readonly number[] => Array.from({ length: n }, (_, i) => i)

export function manual(time: number, units = 4): Bolus {
  return { time, units, type: 'manual', isBasal: false }
}

export function smb(time: number, units = 0.2): Bolus {
  return { time, units, type: 'smb', isBasal: false }
}

export function carbs(time: number, grams = 50, durationMs = 0): CarbEntry {
  return { time, grams, durationMs }
}

export function temp(time: number, rate: number, minutes = 180): TempBasal {
  return { time, rate, durationMs: minutes * MINUTE }
}

/** A pump that confirms the scheduled rate every hour, so that insulin is known all the time. */
export function steadyBasal(days: number, rate = 1): readonly TempBasal[] {
  return range(days * 24).map((hour) => temp(at(0, hour), rate, 60))
}

/** A smooth bump that starts at `start`, peaks at `peak` and is back at `end` (minutes). */
export function bump(minute: number, start: number, peak: number, end: number, height: number): number {
  if (minute <= start || minute >= end) return 0
  const share = minute < peak ? (minute - start) / (peak - start) : (end - minute) / (end - peak)
  return height * Math.sin((share * Math.PI) / 2) ** 2
}

/** Realistic, well-controlled data with random meals and noise but no built-in pattern. */
export function patternless(days: number, seed: number): AnalysisInput {
  const random = seededRandom(seed)
  const meals = range(days).flatMap((day) =>
    [7.5, 12, 18].map((hour) => ({
      time: at(day, 0, Math.round(hour * 60 + (random() - 0.5) * 80)),
      grams: 30 + Math.round(random() * 40),
      height: 25 + random() * 55,
    })),
  )
  const rareLows = range(days).flatMap((day) =>
    random() < 0.25 ? [at(day, 0, Math.floor(random() * 1400))] : [],
  )
  const dayLevel = range(days).map(() => 112 + (random() - 0.5) * 24)
  let drift = 0
  const readings = glucose(days, (day, minute) => {
    const time = at(day, 0, minute)
    drift = 0.985 * drift + (random() - 0.5) * 5
    const food = meals.reduce((sum, m) => {
      const after = (time - m.time) / MINUTE
      return sum + bump(after, 0, 65, 210, m.height)
    }, 0)
    const low = rareLows.reduce((sum, t) => sum + bump((time - t) / MINUTE, 0, 40, 90, 62), 0)
    return Math.max(45, dayLevel[day]! + drift + food - low)
  })
  return input(days, {
    glucose: readings,
    carbs: meals.map((m) => carbs(m.time, m.grams)),
    boluses: meals.map((m) => manual(m.time - Math.round(random() * 12) * MINUTE, m.grams / 10)),
    tempBasals: range(days * 48).map((i) => temp(at(0, 0, i * 30), 0.75 + random() * 0.5, 30)),
  })
}
