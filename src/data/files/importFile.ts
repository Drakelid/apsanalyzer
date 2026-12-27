import { z } from 'zod'
import { mapDocuments, MMOL_FACTOR } from '../nightscout/mapping'
import { recordKey, type DataRecord, type RecordBatch } from '../records'
import { parseCsv } from './csv'
import { guessOrder, readTime, type DateOrder, type TimeReader } from './dates'

export interface TableFile {
  readonly kind: 'table'
  readonly headers: readonly string[]
  readonly rows: readonly (readonly string[])[]
}

export type ParsedFile =
  | TableFile
  | {
      readonly kind: 'nightscout'
      readonly entries: readonly unknown[]
      readonly treatments: readonly unknown[]
    }
  | { readonly kind: 'unreadable' }

export type GlucoseUnit = 'mmol' | 'mgdl'

/** Which column holds what. Columns are given by position, or null when the file has none. */
export interface ColumnMapping {
  readonly time: number | null
  readonly glucose: number | null
  readonly insulin: number | null
  readonly longActing: number | null
  readonly carbs: number | null
  readonly unit: GlucoseUnit
  readonly order: DateOrder
}

const HEADER_SEARCH_ROWS = 10
const HIGHEST_MMOL = 36
/** Dexcom writes these words outside the sensor's range of 40 to 400 mg/dL. */
const LOW_MGDL = 39
const HIGH_MGDL = 401

const TIME_HEADER = /time ?stamp|date ?time|\btime\b|\bdate\b|tidspunkt|dato|tid\b/i
const GLUCOSE_HEADERS = [/historic glucose/i, /glucose value/i, /\bsgv\b/i, /glucose|glukose|blodsukker|\bbg\b/i]
const INSULIN_HEADERS = [/rapid.?acting insulin \(units\)/i, /insulin value/i, /insulin|bolus/i]
/** LibreView has a column of its own for long-acting insulin, and others for text such as "yes". */
const LONG_ACTING_HEADERS = [/long.?acting insulin.*\(units\)/i, /^long.?acting/i]
const NOT_MEAL_INSULIN = /long.?acting|non.?numeric/i
/** Dexcom Clarity puts all insulin in one column, and the kind of insulin in this one. */
const SUBTYPE_HEADER = /event subtype/i
const CARB_HEADERS = [/carb.*\(gram/i, /carb value/i, /carb|karbo/i]

const objectList = z.array(z.record(z.string(), z.unknown())).min(1)

function cellText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function readJson(text: string): ParsedFile {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { kind: 'unreadable' }
  }
  const parsed = objectList.safeParse(data)
  if (!parsed.success) return { kind: 'unreadable' }
  const entries = parsed.data.filter((d) => 'sgv' in d)
  const treatments = parsed.data.filter((d) => 'eventType' in d)
  if (entries.length + treatments.length > 0) return { kind: 'nightscout', entries, treatments }
  const headers = [...new Set(parsed.data.flatMap((d) => Object.keys(d)))]
  return {
    kind: 'table',
    headers,
    rows: parsed.data.map((d) => headers.map((h) => cellText(d[h]))),
  }
}

/** Some exports start with a line about the report, so the header is not always the first line. */
function headerIndex(rows: readonly (readonly string[])[]): number {
  const index = rows
    .slice(0, HEADER_SEARCH_ROWS)
    .findIndex(
      (row) =>
        row.filter((c) => c !== '').length >= 2 &&
        row.some((c) => TIME_HEADER.test(c)) &&
        !row.some((c) => readTime(c, { order: 'ymd', offsetAt: () => 0 }) !== null),
    )
  return Math.max(0, index)
}

export function parseFile(text: string): ParsedFile {
  if (/^\uFEFF?\s*[[{]/.test(text)) return readJson(text.replace(/^\uFEFF/, ''))
  const rows = parseCsv(text)
  const start = headerIndex(rows)
  const headers = rows[start]
  if (headers === undefined || headers.length < 2 || rows.length < start + 2) {
    return { kind: 'unreadable' }
  }
  return { kind: 'table', headers, rows: rows.slice(start + 1) }
}

function findHeader(
  headers: readonly string[],
  patterns: readonly RegExp[],
  excluded?: RegExp,
): number | null {
  for (const pattern of patterns) {
    const index = headers.findIndex((h) => pattern.test(h) && excluded?.test(h) !== true)
    if (index >= 0) return index
  }
  return null
}

function readNumber(text: string | undefined): number | null {
  if (text === undefined || text.trim() === '') return null
  const value = Number(text.trim().replace(',', '.'))
  return Number.isFinite(value) ? value : null
}

/** A first guess from the column names and values. The user confirms it before the import. */
export function suggestMapping(file: TableFile): ColumnMapping {
  const { headers, rows } = file
  const time = findHeader(headers, [/time ?stamp|date ?time/i, TIME_HEADER])
  const glucose = findHeader(headers, GLUCOSE_HEADERS)
  const values = glucose === null ? [] : rows.map((r) => readNumber(r[glucose])).filter((v) => v !== null)
  const typical = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const header = glucose === null ? '' : headers[glucose]!
  const isMmol = /mmol/i.test(header) || (!/mg/i.test(header) && typical !== undefined && typical <= HIGHEST_MMOL)
  return {
    time,
    glucose,
    insulin: findHeader(headers, INSULIN_HEADERS, NOT_MEAL_INSULIN),
    longActing: findHeader(headers, LONG_ACTING_HEADERS),
    carbs: findHeader(headers, CARB_HEADERS),
    unit: isMmol ? 'mmol' : 'mgdl',
    order: time === null ? 'ymd' : guessOrder(rows.slice(0, 500).map((r) => r[time] ?? '')),
  }
}

function readGlucose(text: string | undefined, unit: GlucoseUnit): number | null {
  if (/^low$/i.test(text?.trim() ?? '')) return LOW_MGDL
  if (/^high$/i.test(text?.trim() ?? '')) return HIGH_MGDL
  const value = readNumber(text)
  if (value === null || value <= 0) return null
  return unit === 'mmol' ? value * MMOL_FACTOR : value
}

/**
 * Turns rows into records. Keys are built from the content, so importing the same file again
 * replaces the records instead of adding them twice.
 */
export function tableRecords(
  connectionId: string,
  file: TableFile,
  mapping: ColumnMapping,
  offsetAt: TimeReader['offsetAt'],
): RecordBatch {
  const records: DataRecord[] = []
  const seen = new Map<string, number>()
  const reader: TimeReader = { order: mapping.order, offsetAt }
  const subtype = findHeader(file.headers, [SUBTYPE_HEADER])
  let skipped = 0
  const keyFor = (id: string): string => {
    const count = (seen.get(id) ?? 0) + 1
    seen.set(id, count)
    // Two equal doses in the same minute are two doses.
    return recordKey(connectionId, count === 1 ? id : `${id}#${count}`)
  }
  const cell = (row: readonly string[], column: number | null): string | undefined =>
    column === null ? undefined : row[column]

  for (const row of file.rows) {
    const mgdl = readGlucose(cell(row, mapping.glucose), mapping.unit)
    const units = readNumber(cell(row, mapping.insulin))
    const longActing = readNumber(cell(row, mapping.longActing))
    const grams = readNumber(cell(row, mapping.carbs))
    if (mgdl === null && units === null && longActing === null && grams === null) continue
    const read = readTime(cell(row, mapping.time) ?? '', reader)
    if (read === null) {
      skipped++
      continue
    }
    const { time, offsetMin } = read
    const base = { connectionId, time, offsetMin }
    if (mgdl !== null) {
      const key = recordKey(connectionId, `g-${time}`)
      records.push({ ...base, key, kind: 'glucose', value: { time, mgdl, device: 'file' } })
    }
    const doses = [
      { id: 'i', units, isBasal: /long/i.test(cell(row, subtype) ?? '') },
      { id: 'l', units: longActing, isBasal: true },
    ]
    for (const dose of doses) {
      if (dose.units === null || dose.units <= 0) continue
      records.push({
        ...base,
        key: keyFor(`${dose.id}-${time}-${dose.units}`),
        kind: 'bolus',
        value: { time, units: dose.units, type: 'manual', isBasal: dose.isBasal, concentration: 1 },
      })
    }
    if (grams !== null && grams > 0) {
      const key = keyFor(`c-${time}-${grams}`)
      records.push({ ...base, key, kind: 'carbs', value: { time, grams, durationMs: 0 } })
    }
  }
  return { records, deleted: [], skipped }
}

/** Records from a Nightscout export, which needs no choices by the user. */
export function nightscoutRecords(
  connectionId: string,
  file: Extract<ParsedFile, { kind: 'nightscout' }>,
): RecordBatch {
  const parts = [
    mapDocuments(connectionId, 'entries', file.entries),
    mapDocuments(connectionId, 'treatments', file.treatments),
  ]
  return {
    records: parts.flatMap((p) => p.records),
    deleted: [],
    skipped: parts.reduce((sum, p) => sum + p.skipped, 0),
  }
}
