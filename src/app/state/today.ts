import { DAY, MINUTE, type DayNumber } from '../../analysis/types'

/** Today by the clock of this phone. */
export function todayHere(): DayNumber {
  const now = new Date()
  return Math.floor((now.getTime() - now.getTimezoneOffset() * MINUTE) / DAY)
}

const YEARS_BACK = 10

/** No source reaches further back. Dates before this are half-typed years. */
export const earliestDay = (): DayNumber => todayHere() - YEARS_BACK * 366
