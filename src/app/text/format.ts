import { DAY, HOUR, MINUTE, type DayNumber, type Period } from '../../analysis/types'

export type Unit = 'mmol' | 'mgdl'

const MMOL_FACTOR = 18.0182
const LOCALE = 'en-GB'

const weekdayDate = new Intl.DateTimeFormat(LOCALE, {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
})
const shortDate = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', timeZone: 'UTC' })
const longDate = new Intl.DateTimeFormat(LOCALE, {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
})

export const formatDay = (day: DayNumber): string => weekdayDate.format(day * DAY)
export const formatShortDay = (day: DayNumber): string => shortDate.format(day * DAY)
export const formatDayOfMonth = (day: DayNumber): string => String(new Date(day * DAY).getUTCDate())
export const formatLongDay = (day: DayNumber): string => longDate.format(day * DAY)

export function formatPeriod({ startDay, endDay }: Period): string {
  return startDay === endDay
    ? formatShortDay(startDay)
    : `${formatShortDay(startDay)} – ${formatShortDay(endDay)}`
}

/** Minutes since midnight as a time. The end of the day is written as 24:00. */
export function formatClock(minute: number): string {
  const rounded = Math.round(minute)
  const hours = String(Math.floor(rounded / 60)).padStart(2, '0')
  return `${hours}:${String(rounded % 60).padStart(2, '0')}`
}

export function formatDuration(minutes: number): string {
  const total = Math.round(minutes)
  const hours = Math.floor(total / 60)
  const rest = total % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** How long ago, in words that never make old data look current. */
export function formatAge(time: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - time) / MINUTE))
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor((now - time) / HOUR)
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  return `${Math.floor(hours / 24)} days ago`
}

export function toUnit(mgdl: number, unit: Unit): number {
  return unit === 'mmol' ? mgdl / MMOL_FACTOR : mgdl
}

export function toMgdl(value: number, unit: Unit): number {
  return unit === 'mmol' ? value * MMOL_FACTOR : value
}

/** A share above zero is never shown as 0%. */
export function formatPercent(percent: number): string {
  if (percent > 0 && percent < 1) return '<1%'
  if (percent < 100 && percent > 99) return '>99%'
  return `${Math.round(percent)}%`
}

/**
 * Percentages for one bar. Shares below one percent show as "<1%", so that they never look as if they
 * reach a goal of 1%. The others are whole numbers that add up to their own rounded total.
 */
export function formatShares(percents: readonly number[]): readonly string[] {
  const isSmall = (p: number): boolean => p > 0 && p < 1
  const large = percents.map((percent, index) => ({ percent, index })).filter((p) => !isSmall(p.percent))
  const floors = large.reduce((sum, p) => sum + Math.floor(p.percent), 0)
  const missing = Math.round(large.reduce((sum, p) => sum + p.percent, 0)) - floors
  const byRemainder = [...large].sort((a, b) => (b.percent % 1) - (a.percent % 1))
  const raised = new Set(byRemainder.slice(0, Math.max(0, missing)).map((p) => p.index))
  return percents.map((p, i) => (isSmall(p) ? '<1%' : `${Math.floor(p) + (raised.has(i) ? 1 : 0)}%`))
}

export interface Formatter {
  readonly unit: Unit
  readonly unitLabel: string
  /** A value without its unit. */
  value(mgdl: number): string
  /** A value with its unit. */
  glucose(mgdl: number): string
  /** A signed difference with its unit. */
  change(mgdl: number): string
}

export function createFormatter(unit: Unit): Formatter {
  const unitLabel = unit === 'mmol' ? 'mmol/L' : 'mg/dL'
  const value = (mgdl: number): string => toUnit(mgdl, unit).toFixed(unit === 'mmol' ? 1 : 0)
  return {
    unit,
    unitLabel,
    value,
    glucose: (mgdl) => `${value(mgdl)} ${unitLabel}`,
    change: (mgdl) => `${signed(toUnit(mgdl, unit), unit === 'mmol' ? 1 : 0)} ${unitLabel}`,
  }
}

export function signed(value: number, decimals = 0): string {
  const text = Math.abs(value).toFixed(decimals)
  if (Number(text) === 0) return '±0'
  return `${value > 0 ? '+' : '−'}${text}`
}

/** A signed difference between two shares. */
export function signedPoints(value: number, decimals = 0): string {
  const isOne = Number(Math.abs(value).toFixed(decimals)) === 1
  return `${signed(value, decimals)} percentage ${isOne ? 'point' : 'points'}`
}

export const formatUnits = (units: number): string => `${units.toFixed(1)} U`

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

export function minuteFromClock(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text)
  if (match === null) return null
  const minute = Number(match[1]) * 60 + Number(match[2])
  return minute < 1440 ? minute : null
}
