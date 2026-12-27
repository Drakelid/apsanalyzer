import { DAY, MINUTE, type DayNumber, type OffsetSegment, type Period } from './types'

export interface LocalClock {
  offsetAt(time: number): number
  dayOf(time: number): DayNumber
  /** Minutes since local midnight, 0 to 1439. */
  minuteOf(time: number): number
  dayStart(day: DayNumber): number
  /** The instant of a local time, given in minutes after midnight. */
  timeAt(day: DayNumber, minute: number): number
  /** 0 is Monday. */
  weekday(day: DayNumber): number
}

/** Index of the last item whose key is at or before `value`, or -1. */
export function lastIndexAtOrBefore<T>(
  items: readonly T[],
  value: number,
  key: (item: T) => number,
): number {
  let low = 0
  let high = items.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (key(items[mid]!) <= value) low = mid + 1
    else high = mid
  }
  return low - 1
}

/** Items with a key in [from, to), assuming the list is sorted by that key. */
export function sliceByTime<T>(
  items: readonly T[],
  from: number,
  to: number,
  key: (item: T) => number,
): readonly T[] {
  const start = lastIndexAtOrBefore(items, from - 1, key) + 1
  const end = lastIndexAtOrBefore(items, to - 1, key) + 1
  return items.slice(start, end)
}

/** Converts between instants and local time, following recorded offsets through travel and DST. */
/** 0 is Monday. */
export function weekdayOf(day: DayNumber): number {
  return (((day + 3) % 7) + 7) % 7
}

export function createClock(segments: readonly OffsetSegment[]): LocalClock {
  const sorted = [...segments].sort((a, b) => a.from - b.from)
  const offsetAt = (time: number): number => {
    if (sorted.length === 0) return 0
    const index = lastIndexAtOrBefore(sorted, time, (s) => s.from)
    return sorted[Math.max(0, index)]!.offsetMin
  }
  const localMs = (time: number): number => time + offsetAt(time) * MINUTE
  const timeAt = (day: DayNumber, minute: number): number => {
    const local = day * DAY + minute * MINUTE
    // Two steps, because the offset depends on the instant that is being looked for.
    const guess = local - offsetAt(local) * MINUTE
    return local - offsetAt(guess) * MINUTE
  }
  return {
    offsetAt,
    dayOf: (time) => Math.floor(localMs(time) / DAY),
    minuteOf: (time) => {
      const local = localMs(time)
      return Math.floor((local - Math.floor(local / DAY) * DAY) / MINUTE)
    },
    dayStart: (day) => timeAt(day, 0),
    timeAt,
    weekday: weekdayOf,
  }
}

export function daysIn(period: Period): readonly DayNumber[] {
  const length = Math.max(0, period.endDay - period.startDay + 1)
  return Array.from({ length }, (_, i) => period.startDay + i)
}

export function lastDays(endDay: DayNumber, count: number): Period {
  return { startDay: endDay - count + 1, endDay }
}

export function previousPeriod(period: Period): Period {
  const length = period.endDay - period.startDay + 1
  return { startDay: period.startDay - length, endDay: period.startDay - 1 }
}

export function isInPeriod(day: DayNumber, period: Period): boolean {
  return day >= period.startDay && day <= period.endDay
}

/** Whether a local minute lies in a part of the day that may pass midnight. */
export function isInPartOfDay(minute: number, from: number, to: number): boolean {
  return from < to ? minute >= from && minute < to : minute >= from || minute < to
}

export function dayFromIso(iso: string): DayNumber {
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY)
}

export function dayToIso(day: DayNumber): string {
  return new Date(day * DAY).toISOString().slice(0, 10)
}
