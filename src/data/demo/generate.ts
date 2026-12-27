import { seededRandom } from '../../analysis/stats'
import { DAY, HOUR, MINUTE, type DayNumber, type ScheduleBlock } from '../../analysis/types'
import { recordKey, type DataRecord } from '../records'

/**
 * Invented data for trying the app without an account. The same day always gives the same values.
 * It contains a few patterns on purpose: large rises after breakfast, and lows at night that follow
 * a late correction.
 */

const STEP = 5 * MINUTE
const SEED = 7919
/** The invented user changed their breakfast carb ratio on a day that repeats every 45 days. */
const CHANGE_EVERY_DAYS = 45
const CHANGE_DAY_OFFSET = 18
const SITE_DAYS = 3
const CARB_HOURS = 3.5
const BASAL: readonly ScheduleBlock[] = [
  { startMin: 0, value: 0.7 },
  { startMin: 240, value: 0.95 },
  { startMin: 540, value: 0.75 },
  { startMin: 1020, value: 0.85 },
]

interface DemoMeal {
  readonly time: number
  readonly grams: number
  readonly bolusTime: number
  readonly units: number
  readonly height: number
}

interface DemoDay {
  readonly day: DayNumber
  readonly start: number
  readonly level: number
  readonly meals: readonly DemoMeal[]
  readonly correction: { readonly time: number; readonly units: number } | null
  readonly dipAt: number | null
}

function scheduled(minute: number): number {
  return BASAL.reduce((value, block) => (minute >= block.startMin ? block.value : value), 0)
}

/** True after the newest change. Alternates, so that there is always a recent one to compare. */
function hasNewRatio(day: DayNumber): boolean {
  return Math.floor((day + CHANGE_DAY_OFFSET) / CHANGE_EVERY_DAYS) % 2 === 0
}

function planDay(day: DayNumber, offsetMin: number): DemoDay {
  const random = seededRandom(day * SEED)
  const start = day * DAY - offsetMin * MINUTE
  const at = (minute: number, spread: number): number =>
    start + Math.round((minute + (random() - 0.5) * spread) / 5) * STEP
  const meal = (minute: number, spread: number, grams: number, height: number): DemoMeal => {
    const time = at(minute, spread)
    const amount = Math.round((grams * (0.8 + random() * 0.4)) / 5) * 5
    return {
      time,
      grams: amount,
      bolusTime: time - Math.round(random() * 3) * STEP,
      units: Math.round((amount / 9) * 10) / 10,
      height: height * (0.8 + random() * 0.4),
    }
  }
  const hasDip = random() < 0.38
  return {
    day,
    start,
    level: 122 + (random() - 0.5) * 16,
    meals: [
      meal(450, 60, 50, hasNewRatio(day) ? 88 : 128),
      meal(735, 70, 45, 48),
      meal(1095, 80, 60, 55),
    ],
    correction: hasDip ? { time: at(1350, 40), units: 1.5 } : null,
    dipAt: hasDip ? at(1440 + 170, 70) : null,
  }
}

function bump(minutes: number, peak: number, end: number, height: number): number {
  if (minutes <= 0 || minutes >= end) return 0
  const share = minutes < peak ? minutes / peak : (end - minutes) / (end - peak)
  return height * Math.sin((share * Math.PI) / 2) ** 2
}

/** Slow waves without a daily rhythm, so that the noise makes no pattern of its own. */
function noise(time: number): number {
  const hours = time / HOUR
  return (
    9 * Math.sin(hours / 1.37) + 7 * Math.sin(hours / 0.61 + 2) + 4 * Math.sin(hours / 0.23 + 1)
  )
}

function glucoseAt(time: number, today: DemoDay, yesterday: DemoDay): number {
  const share = Math.min(1, Math.max(0, (time - today.start) / (3 * HOUR)))
  const level = yesterday.level + (today.level - yesterday.level) * share
  const food = [...yesterday.meals, ...today.meals].reduce(
    (sum, m) => sum + bump((time - m.time) / MINUTE, 70, 230, m.height),
    0,
  )
  const dips = [yesterday.dipAt, today.dipAt].reduce<number>(
    (sum, dip) => (dip === null ? sum : sum + bump((time - dip) / MINUTE + 60, 60, 130, 68)),
    0,
  )
  return Math.round(Math.max(48, level + noise(time) + food - dips))
}

function carbsOnBoard(time: number, meals: readonly DemoMeal[]): number {
  return meals.reduce((sum, m) => {
    const share = 1 - (time - m.time) / (CARB_HOURS * HOUR)
    return time < m.time ? sum : sum + m.grams * Math.max(0, share)
  }, 0)
}

function insulinOnBoard(time: number, days: readonly DemoDay[]): number {
  const doses = days.flatMap((d) => [
    ...d.meals.map((m) => ({ time: m.bolusTime, units: m.units })),
    ...(d.correction === null ? [] : [d.correction]),
  ])
  return doses.reduce((sum, dose) => {
    const hours = (time - dose.time) / HOUR
    return hours < 0 || hours > 6 ? sum : sum + dose.units * (1 - hours / 6) ** 2
  }, 0.2)
}

export interface DemoOptions {
  readonly connectionId: string
  readonly from: number
  readonly to: number
  readonly offsetAt: (time: number) => number
}

function dayRecords(day: DayNumber, options: DemoOptions): readonly DataRecord[] {
  const offsetMin = options.offsetAt(day * DAY)
  const today = planDay(day, offsetMin)
  const yesterday = planDay(day - 1, offsetMin)
  const base = (id: string, time: number) => ({
    key: recordKey(options.connectionId, `${day}-${id}`),
    connectionId: options.connectionId,
    time,
    offsetMin,
  })
  const random = seededRandom(day * SEED + 1)
  const steps = Array.from({ length: DAY / STEP }, (_, i) => today.start + i * STEP)

  const readings = steps.flatMap((time, i): readonly DataRecord[] => {
    const mgdl = glucoseAt(time, today, yesterday)
    const iob = insulinOnBoard(time, [yesterday, today])
    const cob = carbsOnBoard(time, [...yesterday.meals, ...today.meals])
    const status = { time, iob: Math.round(iob * 100) / 100, cob: Math.round(cob) }
    return [
      { ...base(`g${i}`, time), kind: 'glucose', value: { time, mgdl, device: 'demo' } },
      { ...base(`s${i}`, time), kind: 'status', value: status },
    ]
  })
  const loop = steps
    .filter((_, i) => i % 6 === 0)
    .flatMap((time, i): readonly DataRecord[] => {
      const mgdl = glucoseAt(time, today, yesterday)
      const push = Math.max(-1, Math.min(0.9, (mgdl - 125) / 70 + (random() - 0.5) * 0.3))
      const rate = Math.round(scheduled((time - today.start) / MINUTE) * (1 + push) * 20) / 20
      const temp: DataRecord = {
        ...base(`t${i}`, time),
        kind: 'tempBasal',
        value: { time, durationMs: 30 * MINUTE, rate: Math.max(0, rate) },
      }
      if (mgdl < 165) return [temp]
      const value = { time, units: 0.3, type: 'smb', isBasal: false, concentration: 1 } as const
      return [temp, { ...base(`b${i}`, time), kind: 'bolus', value }]
    })
  const manual = [
    ...today.meals.map((m) => ({ time: m.bolusTime, units: m.units })),
    ...(today.correction === null ? [] : [today.correction]),
  ].map(
    ({ time, units }, i): DataRecord => ({
      ...base(`m${i}`, time),
      kind: 'bolus',
      value: { time, units, type: 'manual', isBasal: false, concentration: 1 },
    }),
  )
  const carbs = today.meals.map(
    ({ time, grams }, i): DataRecord => ({
      ...base(`c${i}`, time),
      kind: 'carbs',
      value: { time, grams, durationMs: 0 },
    }),
  )
  const siteAt = today.start + 17 * HOUR
  const site: readonly DataRecord[] =
    day % SITE_DAYS === 0
      ? [
          {
            ...base('site', siteAt),
            kind: 'event',
            value: { time: siteAt, type: 'siteChange', durationMs: 0, notes: '' },
          },
        ]
      : []
  return [...readings, ...loop, ...manual, ...carbs, ...site]
}

function profileRecord(day: DayNumber, options: DemoOptions): DataRecord {
  const offsetMin = options.offsetAt(day * DAY)
  const time = day * DAY - offsetMin * MINUTE
  const breakfast = hasNewRatio(day) ? 9 : 11
  return {
    key: recordKey(options.connectionId, `profile-${day}`),
    connectionId: options.connectionId,
    time,
    offsetMin,
    kind: 'profile',
    value: {
      start: time,
      name: 'Demo',
      basal: BASAL,
      isf: [{ startMin: 0, value: 50 }],
      carbRatio: [
        { startMin: 0, value: breakfast },
        { startMin: 660, value: 9 },
      ],
      isTemporary: false,
      durationMs: 0,
      origin: 'effective',
    },
  }
}

export function demoRecords(options: DemoOptions): readonly DataRecord[] {
  const localDay = (time: number): DayNumber =>
    Math.floor((time + options.offsetAt(time) * MINUTE) / DAY)
  const first = localDay(options.from)
  const last = localDay(options.to)
  const days = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const changes = days.filter((d) => d === first || hasNewRatio(d) !== hasNewRatio(d - 1))
  return [
    ...changes.map((d) => profileRecord(d, options)),
    ...days.flatMap((d) => dayRecords(d, options)),
  ].filter((r) => r.time <= options.to)
}
