import type { LoopMode, ScheduleBlock, TherapyEventType } from '../../analysis/types'
import { HOUR, MINUTE } from '../../analysis/types'
import {
  documentKeys,
  recordKey,
  type DataRecord,
  type GlucoseRecord,
  type ProfileOrigin,
  type RecordBatch,
  type StatusRecord,
  type TreatmentRecord,
} from '../records'
import {
  deviceStatusSchema,
  entrySchema,
  profileDocumentSchema,
  profileValuesSchema,
  treatmentSchema,
  type DeviceStatus,
  type Entry,
  type ProfileDocument,
  type ProfileValues,
  type Treatment,
} from './schemas'

export const MMOL_FACTOR = 18.0182
/** Glucose above this cannot be mmol/L, and glucose below it cannot be mg/dL. */
const HIGHEST_MMOL = 36
const FOREVER_MS = 365 * 24 * HOUR
const EARLIEST = Date.UTC(2010, 0, 1)

export type Collection = 'entries' | 'treatments' | 'devicestatus' | 'profile'

interface Base {
  readonly key: string
  readonly connectionId: string
  readonly time: number
  readonly offsetMin: number | null
}

/** 'ignored' is a valid document that this app has no use for. */
type Mapped = readonly DataRecord[] | 'ignored' | 'invalid'

interface AnyDocument {
  readonly identifier?: string | null
  readonly _id?: string | null
  readonly date?: number | null
  readonly mills?: number | null
  readonly created_at?: string | number | null
  readonly utcOffset?: number | null
}

export function documentId(document: AnyDocument): string | null {
  return document.identifier ?? document._id ?? null
}

/** AAPS writes `date`. Older uploaders often have only `created_at`, as text or as a number. */
export function documentTime(document: AnyDocument): number | null {
  const direct = document.date ?? document.mills
  if (direct !== null && direct !== undefined && direct >= EARLIEST) return direct
  const created = document.created_at
  if (created === null || created === undefined) return null
  const text = String(created).trim()
  const parsed = /^\d{12,}$/.test(text) ? Number(text) : Date.parse(text)
  return Number.isFinite(parsed) && parsed >= EARLIEST ? parsed : null
}

function baseOf(connectionId: string, document: AnyDocument): Base | null {
  const id = documentId(document)
  const time = documentTime(document)
  if (id === null || time === null) return null
  return {
    key: recordKey(connectionId, id),
    connectionId,
    time,
    offsetMin: document.utcOffset ?? null,
  }
}

function toMgdl(value: number, units: string | null | undefined): number {
  const isMmol = /mmol/i.test(units ?? '') && value <= HIGHEST_MMOL
  return isMmol ? value * MMOL_FACTOR : value
}

function mapEntry(connectionId: string, entry: Entry): Mapped {
  if (entry.type !== 'sgv' && !(entry.type == null && entry.sgv != null)) return 'ignored'
  const base = baseOf(connectionId, entry)
  if (base === null || entry.sgv == null || entry.sgv <= 0) return 'invalid'
  const record: GlucoseRecord = {
    ...base,
    kind: 'glucose',
    value: { time: base.time, mgdl: toMgdl(entry.sgv, entry.units), device: entry.device ?? '' },
  }
  return [record]
}

function durationOf(t: Treatment): number {
  const ms = t.durationInMilliseconds ?? (t.duration ?? 0) * MINUTE
  return Math.min(Math.max(0, ms), FOREVER_MS)
}

/** SMBs arrive with the event type "Correction Bolus", so only `type` tells them apart. */
function bolusType(t: Treatment): 'manual' | 'smb' | 'priming' {
  if (t.type === 'SMB' || t.isSMB === true || t.eventType === 'SMB') return 'smb'
  return t.type === 'PRIMING' ? 'priming' : 'manual'
}

/** The text comes from outside, so names that every object has, such as "constructor", must not match. */
function lookUp<T>(table: Readonly<Record<string, T>>, key: string | null | undefined): T | undefined {
  return key != null && Object.hasOwn(table, key) ? table[key] : undefined
}

const MODES: Readonly<Record<string, LoopMode>> = {
  CLOSED_LOOP: 'closed',
  RESUME: 'closed',
  CLOSED_LOOP_LGS: 'lowSuspendOnly',
  OPEN_LOOP: 'open',
  DISCONNECTED_PUMP: 'noInsulin',
  SUSPENDED_BY_PUMP: 'noInsulin',
}

function mapLoopMode(base: Base, t: Treatment): TreatmentRecord {
  const mode = lookUp(MODES, t.mode) ?? 'off'
  // Open-ended modes are uploaded with a very long duration and originalDuration 0.
  const duration = t.originalDuration ?? durationOf(t)
  const isOpenEnded = duration <= 0 || duration >= FOREVER_MS
  return {
    ...base,
    kind: 'loopMode',
    value: { start: base.time, end: isOpenEnded ? null : base.time + duration, mode },
  }
}

function toSchedule(items: ProfileValues['basal']): readonly ScheduleBlock[] {
  return items
    .map((item) => {
      const [hours = 0, minutes = 0] = (item.time ?? '00:00').split(':').map(Number)
      const startMin =
        item.timeAsSeconds != null ? Math.round(item.timeAsSeconds / 60) : hours * 60 + minutes
      return { startMin, value: item.value }
    })
    .filter((b) => Number.isFinite(b.value) && b.startMin >= 0 && b.startMin < 1440)
    .sort((a, b) => a.startMin - b.startMin)
}

/** Applies a percentage and a shift in hours, as AAPS does for a customised profile switch. */
export function adjustSchedule(
  blocks: readonly ScheduleBlock[],
  factor: number,
  shiftHours: number,
): readonly ScheduleBlock[] {
  const scaled = blocks.map((b) => ({ ...b, value: b.value * factor }))
  if (shiftHours % 24 === 0 || scaled.length === 0) return scaled
  const shift = shiftHours * 60
  const moved = scaled
    .map((b) => ({ ...b, startMin: (((b.startMin + shift) % 1440) + 1440) % 1440 }))
    .sort((a, b) => a.startMin - b.startMin)
  return moved[0]!.startMin === 0
    ? moved
    : [{ startMin: 0, value: moved[moved.length - 1]!.value }, ...moved]
}

function parseProfile(json: string | null | undefined): ProfileValues | null {
  if (json == null) return null
  try {
    const parsed = profileValuesSchema.safeParse(JSON.parse(json))
    return parsed.success && parsed.data.basal.length > 0 ? parsed.data : null
  } catch {
    // Not JSON. The caller counts the document as skipped.
    return null
  }
}

function profileValue(
  time: number,
  name: string,
  values: ProfileValues,
  options: {
    percentage: number
    shiftHours: number
    durationMs: number
    origin: ProfileOrigin
  },
) {
  const factor = options.percentage / 100
  const isfFactor = /mmol/i.test(values.units ?? '') ? MMOL_FACTOR : 1
  const adjust = (items: ProfileValues['basal'], f: number): readonly ScheduleBlock[] =>
    adjustSchedule(toSchedule(items), f, options.shiftHours)
  return {
    start: time,
    name,
    basal: adjust(values.basal, factor),
    isf: adjust(values.sens, isfFactor / factor),
    carbRatio: adjust(values.carbratio, 1 / factor),
    isTemporary: options.durationMs > 0,
    durationMs: options.durationMs,
    origin: options.origin,
  }
}

/** The profile actually in use. AAPS uploads it as a note, with percentage and shift applied. */
function mapEffectiveProfile(base: Base, t: Treatment): Mapped {
  const values = parseProfile(t.profileJson)
  if (values === null) return 'invalid'
  return [
    {
      ...base,
      kind: 'profile',
      value: profileValue(base.time, t.originalProfileName ?? '', values, {
        percentage: 100,
        shiftHours: 0,
        durationMs: Math.max(0, t.originalDuration ?? 0),
        origin: 'effective',
      }),
    },
  ]
}

function mapProfileSwitch(base: Base, t: Treatment): Mapped {
  const values = parseProfile(t.profileJson)
  if (values === null) return t.profileJson == null ? 'ignored' : 'invalid'
  const percentage = t.percentage != null && t.percentage > 0 ? t.percentage : 100
  const shift = t.timeshift ?? 0
  return [
    {
      ...base,
      kind: 'profile',
      value: profileValue(base.time, t.originalProfileName ?? t.profile ?? '', values, {
        percentage,
        // AAPS 3 and 4 send hours. Values above a day can only be milliseconds.
        shiftHours: Math.abs(shift) > 24 ? shift / HOUR : shift,
        durationMs: Math.max(0, t.originalDuration ?? durationOf(t)),
        origin: 'switch',
      }),
    },
  ]
}

const EVENTS: Readonly<Record<string, TherapyEventType>> = {
  'Site Change': 'siteChange',
  'Sensor Change': 'sensorChange',
  'Sensor Start': 'sensorChange',
  'Insulin Change': 'insulinChange',
  Exercise: 'exercise',
  Note: 'note',
  Announcement: 'note',
  Question: 'note',
}

function mapTempTarget(base: Base, t: Treatment): TreatmentRecord {
  return {
    ...base,
    kind: 'tempTarget',
    value: {
      time: base.time,
      durationMs: durationOf(t),
      low: toMgdl(t.targetBottom ?? 0, t.units),
      high: toMgdl(t.targetTop ?? 0, t.units),
    },
  }
}

function mapTempBasal(base: Base, t: Treatment): Mapped {
  const rate = t.rate ?? t.absolute
  const durationMs = durationOf(t)
  // A temp basal of no duration only ends the one before it.
  if (rate == null && durationMs > 0) return 'invalid'
  return [
    { ...base, kind: 'tempBasal', value: { time: base.time, durationMs, rate: Math.max(0, rate ?? 0) } },
  ]
}

/**
 * The part of a combo bolus given over time. AAPS sends the whole dose as `enteredinsulin`. An
 * extended bolus that stands in for a temp basal arrives as a temp basal instead, so nothing is
 * counted twice.
 */
function extendedUnits(t: Treatment): number {
  if (t.eventType !== 'Combo Bolus' || t.enteredinsulin == null) return 0
  return t.splitExt != null
    ? (t.enteredinsulin * t.splitExt) / 100
    : t.enteredinsulin - (t.insulin ?? 0)
}

function mapInsulinAndCarbs(base: Base, t: Treatment): readonly TreatmentRecord[] {
  const records: TreatmentRecord[] = []
  const bolus = {
    time: base.time,
    type: bolusType(t),
    isBasal: t.isBasalInsulin === true,
    concentration: t.icfg?.concentration ?? 1,
  }
  if (t.insulin != null && t.insulin > 0) {
    records.push({ ...base, kind: 'bolus', value: { ...bolus, units: t.insulin } })
  }
  const extended = extendedUnits(t)
  if (extended > 0) {
    records.push({
      ...base,
      key: records.length > 0 ? `${base.key}#extended` : base.key,
      kind: 'bolus',
      value: { ...bolus, units: extended, durationMs: durationOf(t) },
    })
  }
  if (t.carbs != null && t.carbs > 0) {
    records.push({
      ...base,
      // Older uploaders put insulin and carbs in one document, which needs two keys here.
      key: records.length > 0 ? `${base.key}#carbs` : base.key,
      kind: 'carbs',
      value: { time: base.time, grams: t.carbs, durationMs: durationOf(t) },
    })
  }
  return records
}

function mapTreatment(connectionId: string, t: Treatment): Mapped {
  const base = baseOf(connectionId, t)
  if (base === null) return 'invalid'
  const doses = mapInsulinAndCarbs(base, t)
  if (doses.length > 0) return doses
  switch (t.eventType) {
    case 'Temp Basal':
    case 'Temp Basal Start':
      return mapTempBasal(base, t)
    case 'Temporary Target':
    case 'Temporary Target Cancel':
      return [mapTempTarget(base, t)]
    case 'Profile Switch':
      return mapProfileSwitch(base, t)
    case 'OpenAPS Offline':
      return [mapLoopMode(base, t)]
    case 'Note':
      if (t.profileJson != null) return mapEffectiveProfile(base, t)
  }
  const type = lookUp(EVENTS, t.eventType)
  if (type === undefined) return 'ignored'
  return [
    {
      ...base,
      kind: 'event',
      value: { time: base.time, type, durationMs: durationOf(t), notes: t.notes ?? '' },
    },
  ]
}

function mapStatus(connectionId: string, status: DeviceStatus): Mapped {
  if (status.openaps == null) return 'ignored'
  const base = baseOf(connectionId, status)
  if (base === null) return 'invalid'
  const { suggested, enacted, iob } = status.openaps
  const record: StatusRecord = {
    ...base,
    kind: 'status',
    value: {
      time: base.time,
      iob: iob?.iob ?? suggested?.IOB ?? enacted?.IOB ?? null,
      cob: suggested?.COB ?? enacted?.COB ?? null,
    },
  }
  return [record]
}

/** The profile store has no history of its own. It is a fallback for sites without switches. */
function mapProfileStore(connectionId: string, document: ProfileDocument): Mapped {
  const base = baseOf(connectionId, {
    ...document,
    date: document.startDate != null ? Date.parse(document.startDate) : document.date,
  })
  if (base === null) return 'invalid'
  const name = document.defaultProfile ?? ''
  const parsed = profileValuesSchema.safeParse(document.store?.[name])
  if (!parsed.success || parsed.data.basal.length === 0) return 'invalid'
  return [
    {
      ...base,
      kind: 'profile',
      value: profileValue(base.time, name, parsed.data, {
        percentage: 100,
        shiftHours: 0,
        durationMs: 0,
        origin: 'store',
      }),
    },
  ]
}

function mapDocument(connectionId: string, collection: Collection, raw: unknown): Mapped {
  switch (collection) {
    case 'entries': {
      const parsed = entrySchema.safeParse(raw)
      return parsed.success ? mapEntry(connectionId, parsed.data) : 'invalid'
    }
    case 'treatments': {
      const parsed = treatmentSchema.safeParse(raw)
      return parsed.success ? mapTreatment(connectionId, parsed.data) : 'invalid'
    }
    case 'devicestatus': {
      const parsed = deviceStatusSchema.safeParse(raw)
      return parsed.success ? mapStatus(connectionId, parsed.data) : 'invalid'
    }
    case 'profile': {
      const parsed = profileDocumentSchema.safeParse(raw)
      return parsed.success ? mapProfileStore(connectionId, parsed.data) : 'invalid'
    }
  }
}

interface Identity {
  readonly id: string | null
  readonly isDeleted: boolean
}

function identify(raw: unknown): Identity {
  const parsed = treatmentSchema.pick({ identifier: true, _id: true, isValid: true }).safeParse(raw)
  if (!parsed.success) return { id: null, isDeleted: false }
  return { id: documentId(parsed.data), isDeleted: parsed.data.isValid === false }
}

export function mapDocuments(
  connectionId: string,
  collection: Collection,
  documents: readonly unknown[],
): RecordBatch {
  const records: DataRecord[] = []
  const deleted: string[] = []
  const emptied: string[] = []
  // A search by two dates can return the same document twice.
  const skipped = new Set<unknown>()
  for (const raw of documents) {
    const { id, isDeleted } = identify(raw)
    if (isDeleted && id !== null) {
      deleted.push(...documentKeys(recordKey(connectionId, id)))
      continue
    }
    const mapped = mapDocument(connectionId, collection, raw)
    if (mapped === 'invalid') skipped.add(id ?? raw)
    else if (mapped !== 'ignored') records.push(...mapped)
    else if (collection === 'treatments' && id !== null) {
      emptied.push(...documentKeys(recordKey(connectionId, id)))
    }
  }
  return { records, deleted, emptied, skipped: skipped.size }
}
