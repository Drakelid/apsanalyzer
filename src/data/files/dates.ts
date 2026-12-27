import { HOUR, MINUTE } from '../../analysis/types'

export type DateOrder = 'ymd' | 'dmy' | 'mdy'

export interface LocalTime {
  readonly time: number
  readonly offsetMin: number
}

export interface TimeReader {
  readonly order: DateOrder
  readonly offsetAt: (time: number) => number
}

/** Offsets of an IANA time zone. Results are kept per hour, because looking one up is slow. */
export function zoneOffset(zone: string): (time: number) => number {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  })
  const known = new Map<number, number>()
  return (time) => {
    // Quarter hours, because a few zones change at :30 or :45.
    const slot = Math.floor(time / (15 * MINUTE)) * 15 * MINUTE
    const cached = known.get(slot)
    if (cached !== undefined) return cached
    const parts = new Map(format.formatToParts(slot).map((p) => [p.type, Number(p.value)]))
    const part = (type: Intl.DateTimeFormatPartTypes): number => parts.get(type) ?? 0
    const local = Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
    )
    const offset = Math.round((local - slot) / MINUTE)
    known.set(slot, offset)
    return offset
  }
}

const DATE = /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})(?:[T ,]+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:[.,]\d+)?\s*([AaPp])?\.?[Mm]?\.?)?$/
const WITH_ZONE = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/
const EPOCH = /^\d{12,13}$/

interface Parts {
  readonly year: number
  readonly month: number
  readonly day: number
}

function orderParts(a: number, b: number, c: number, order: DateOrder): Parts {
  if (order === 'ymd' || a > 31) return { year: a, month: b, day: c }
  return order === 'dmy' ? { year: c, month: b, day: a } : { year: c, month: a, day: b }
}

function toLocalMs(text: string, order: DateOrder): number | null {
  const match = DATE.exec(text)
  if (match === null) return null
  const [a, b, c, h = 0, m = 0, s = 0] = match.slice(1, 7).map((v) => Number(v ?? 0))
  const { year, month, day } = orderParts(a!, b!, c!, order)
  const fullYear = year < 100 ? 2000 + year : year
  const half = match[7]?.toLowerCase()
  const hour = half === undefined ? h : (h % 12) + (half === 'p' ? 12 : 0)
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || m > 59) return null
  const local = Date.UTC(fullYear, month - 1, day, hour, m, s)
  // Date.UTC accepts 31 February and moves it to March.
  return new Date(local).getUTCDate() === day ? local : null
}

/** Reads a date and time as written in an export. Null when it is not a valid date. */
export function readTime(text: string, reader: TimeReader): LocalTime | null {
  const trimmed = text.trim()
  if (EPOCH.test(trimmed) || WITH_ZONE.test(trimmed)) {
    const time = EPOCH.test(trimmed) ? Number(trimmed) : Date.parse(trimmed)
    return Number.isFinite(time) ? { time, offsetMin: reader.offsetAt(time) } : null
  }
  const local = toLocalMs(trimmed, reader.order)
  if (local === null) return null
  // Two steps, because the offset depends on the instant that is being looked for.
  const guess = local - reader.offsetAt(local) * MINUTE
  const offsetMin = reader.offsetAt(guess)
  return { time: local - offsetMin * MINUTE, offsetMin }
}

/** Finds the order that fits the most samples. Ambiguous dates fall back to day first. */
export function guessOrder(samples: readonly string[]): DateOrder {
  const orders: readonly DateOrder[] = ['ymd', 'dmy', 'mdy']
  const offsetAt = (): number => 0
  const spanOf = (order: DateOrder): { readonly valid: number; readonly span: number } => {
    const times = samples.flatMap((s) => {
      const read = readTime(s, { order, offsetAt })
      return read === null || read.time < Date.UTC(2000, 0, 1) ? [] : [read.time]
    })
    return { valid: times.length, span: Math.max(...times, 0) - Math.min(...times, Infinity) }
  }
  const results = orders.map((order) => ({ order, ...spanOf(order) }))
  // Neighbouring rows lie close together, so the right order also gives the shortest span.
  return results.reduce((best, r) =>
    r.valid > best.valid || (r.valid === best.valid && r.valid > 0 && r.span < best.span - HOUR)
      ? r
      : best,
  ).order
}
