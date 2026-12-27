import type { Table } from 'dexie'
import { lastIndexAtOrBefore, createClock } from '../analysis/time'
import {
  DAY,
  HOUR,
  MINUTE,
  type AnalysisInput,
  type DataType,
  type GlucoseReading,
  type OffsetSegment,
  type Period,
  type ProfileSegment,
} from '../analysis/types'
import {
  readPreferences,
  type AppDatabase,
  type Connection,
  type DayRow,
  type Preferences,
} from './db'
import {
  dataTypeOf,
  type DataRecord,
  type GlucoseRecord,
  type ProfileOrigin,
  type ProfileRecord,
  type TreatmentRecord,
} from './records'
import { DEMO_CONNECTION_ID } from './connections'
import { readRecords, rowsOf } from './store'

/** A reading from a second source is only used where the main one has none this close. */
const FILL_GAP_MS = 7 * MINUTE
/** Some insights look back further than the period on screen. */
const MIN_HISTORY_DAYS = 60

export type DeviceOffset = (time: number) => number

export const browserOffset: DeviceOffset = (time) => -new Date(time).getTimezoneOffset()

/** Combines lists of readings, best source first, without counting any moment twice. */
export function mergeGlucose(
  sources: readonly (readonly GlucoseReading[])[],
): readonly GlucoseReading[] {
  let merged: readonly GlucoseReading[] = []
  for (const source of sources) {
    const kept = merged
    const extra = source.filter((reading) => {
      const before = lastIndexAtOrBefore(kept, reading.time, (r) => r.time)
      const near = [kept[before], kept[before + 1]]
      return !near.some((r) => r !== undefined && Math.abs(r.time - reading.time) < FILL_GAP_MS)
    })
    merged = extra.length === 0 ? kept : [...kept, ...extra].sort((a, b) => a.time - b.time)
  }
  return merged
}

/** Splits one connection by uploading device, because two apps can send the same reading. */
function byDevice(records: readonly GlucoseRecord[]): readonly (readonly GlucoseReading[])[] {
  const groups = new Map<string, GlucoseReading[]>()
  for (const { value } of records) {
    const list = groups.get(value.device)
    const reading = { time: value.time, mgdl: value.mgdl }
    if (list === undefined) groups.set(value.device, [reading])
    else list.push(reading)
  }
  return [...groups.values()].sort((a, b) => b.length - a.length)
}

/** Two sources that are both in use are never equally new, and the choice must not jump between them. */
const STILL_IN_USE_MS = 2 * DAY

/**
 * The first connection that has the data type and is still updated, unless the user has chosen
 * another. Paused connections come last.
 */
export function chooseSource(
  type: DataType,
  connections: readonly Connection[],
  records: readonly DataRecord[],
  chosen: string | undefined,
): string | null {
  const newest = new Map<string, number>()
  for (const record of records) {
    if (dataTypeOf(record.kind) !== type) continue
    newest.set(record.connectionId, Math.max(record.time, newest.get(record.connectionId) ?? -Infinity))
  }
  if (chosen !== undefined && newest.has(chosen)) return chosen
  if (newest.size === 0) return null
  const limit = Math.max(...newest.values()) - STILL_IN_USE_MS
  const inUse = connections.filter((c) => (newest.get(c.id) ?? -Infinity) >= limit)
  return (inUse.find((c) => !c.isPaused) ?? inUse[0])?.id ?? null
}

/** Profiles change rarely, so their age says little. They belong with the insulin they were used for. */
function chooseSources(
  connections: readonly Connection[],
  records: readonly DataRecord[],
  chosen: Preferences['mainSource'],
): Readonly<Partial<Record<DataType, string>>> {
  const insulin = chooseSource('insulin', connections, records, chosen.insulin)
  const wanted = { ...chosen, profiles: chosen.profiles ?? insulin ?? undefined }
  const types: readonly DataType[] = ['glucose', 'insulin', 'carbs', 'profiles', 'loop']
  return Object.fromEntries(
    types.flatMap((type) => {
      const id = chooseSource(type, connections, records, wanted[type])
      return id === null ? [] : [[type, id]]
    }),
  )
}

function compressOffsets(points: readonly OffsetSegment[]): readonly OffsetSegment[] {
  return points.filter((p, i) => i === 0 || p.offsetMin !== points[i - 1]!.offsetMin)
}

function deviceOffsets(from: number, to: number, deviceOffset: DeviceOffset): readonly OffsetSegment[] {
  const hours = Math.max(1, Math.ceil((to - from) / HOUR) + 1)
  const start = Math.floor(from / HOUR) * HOUR
  return compressOffsets(
    Array.from({ length: hours }, (_, i) => ({
      from: start + i * HOUR,
      offsetMin: deviceOffset(start + i * HOUR),
    })),
  )
}

/**
 * Local time for the whole input. AAPS records the offset with every treatment. Some uploaders send
 * 0 because they write UTC, so 0 is only believed when the phone is on UTC as well.
 */
export function buildOffsets(
  records: readonly DataRecord[],
  mode: Preferences['timeZone'],
  from: number,
  to: number,
  deviceOffset: DeviceOffset,
): readonly OffsetSegment[] {
  if (mode === 'device') return deviceOffsets(from, to, deviceOffset)
  const usable = (list: readonly DataRecord[]): readonly OffsetSegment[] =>
    list
      .filter((r) => r.offsetMin !== null && (r.offsetMin !== 0 || deviceOffset(r.time) === 0))
      .map((r) => ({ from: r.time, offsetMin: r.offsetMin! }))
      .sort((a, b) => a.from - b.from)
  const treatments = usable(records.filter((r) => r.kind !== 'glucose' && r.kind !== 'status'))
  const last = treatments.at(-1)
  if (last === undefined) {
    const points = usable(records)
    return points.length === 0 ? deviceOffsets(from, to, deviceOffset) : compressOffsets(points)
  }
  // When treatments have stopped, their offset would miss a later change of the clock.
  const staleFrom = last.from + DAY
  const later = usable(records).filter((p) => p.from >= staleFrom)
  const rest = later.length > 0 || to < staleFrom ? later : deviceOffsets(staleFrom, to, deviceOffset)
  return compressOffsets([...treatments, ...rest])
}


/** Adds the return to the lasting profile after a temporary switch that has no record of its own. */
function withReturns(records: readonly ProfileRecord[]): readonly ProfileSegment[] {
  let lasting: ProfileSegment | null = null
  return records.flatMap(({ value }, i) => {
    const segment: ProfileSegment = {
      start: value.start,
      name: value.name,
      basal: value.basal,
      isf: value.isf,
      carbRatio: value.carbRatio,
      isTemporary: value.isTemporary,
    }
    if (!segment.isTemporary) {
      lasting = segment
      return [segment]
    }
    const end = segment.start + value.durationMs
    const next = records[i + 1]?.time ?? Infinity
    return lasting !== null && end < next ? [segment, { ...lasting, start: end }] : [segment]
  })
}

/**
 * Builds the profile timeline. Effective profiles are what AAPS really used. Switches only fill the
 * time before the first of them, and the profile store only the time before the first switch.
 */
export function buildProfiles(records: readonly ProfileRecord[]): readonly ProfileSegment[] {
  const sorted = [...records].sort((a, b) => a.time - b.time)
  const first = (origins: readonly ProfileOrigin[]): number =>
    sorted.find((r) => origins.includes(r.value.origin))?.time ?? Infinity
  const limits: Readonly<Record<ProfileOrigin, number>> = {
    effective: Infinity,
    switch: first(['effective']),
    store: first(['effective', 'switch']),
  }
  return withReturns(sorted.filter((r) => r.time < limits[r.value.origin]))
}

type ValueOf = { readonly [R in TreatmentRecord as R['kind']]: R['value'] }

function valuesOf<K extends TreatmentRecord['kind']>(
  records: readonly DataRecord[],
  kind: K,
): readonly ValueOf[K][] {
  return records.filter((r) => r.kind === kind).map((r) => r.value as ValueOf[K])
}

/** Two sources can hold the same event, and their clocks can differ a little. */
const SAME_EVENT_MS = 5 * MINUTE

type EventRecord = Extract<TreatmentRecord, { kind: 'event' }>

function withoutCopies(events: readonly EventRecord[]): readonly EventRecord[] {
  const kept: EventRecord[] = []
  for (const event of events) {
    const isCopy = kept.some(
      (k) =>
        k.connectionId !== event.connectionId &&
        k.value.type === event.value.type &&
        Math.abs(k.time - event.time) < SAME_EVENT_MS,
    )
    if (!isCopy) kept.push(event)
  }
  return kept
}

/** Made-up records are only used while there are no others. */
function withoutDemo(records: readonly DataRecord[]): readonly DataRecord[] {
  const real = records.filter((r) => r.connectionId !== DEMO_CONNECTION_ID)
  return real.length === 0 ? records : real
}

/**
 * The lasting loop mode set before the time that is read. AAPS uploads a mode only when it changes, so
 * the one in use can be months old.
 */
async function lastingModeBefore(
  db: AppDatabase,
  connectionIds: readonly string[],
  from: number,
): Promise<readonly TreatmentRecord[]> {
  const found = await Promise.all(
    connectionIds.map(async (id): Promise<readonly TreatmentRecord[]> => {
      const row = await rowsOf(db.treatments, id, -Infinity, Math.floor(from / DAY))
        .reverse()
        .filter((r) => r.records.some((t) => isLastingMode(t) && t.time < from))
        .first()
      return row?.records.filter((t) => isLastingMode(t) && t.time < from).slice(-1) ?? []
    }),
  )
  return found.flat()
}

const isLastingMode = (record: TreatmentRecord): boolean =>
  record.kind === 'loopMode' && record.value.end === null

export interface LoadedInput {
  readonly input: AnalysisInput
  readonly hasData: boolean
  /** Totals may be wrong when insulin of another strength than U100 is used. */
  readonly hasOtherConcentration: boolean
  readonly sources: Readonly<Partial<Record<DataType, string>>>
}

export interface LoadOptions {
  readonly now: number
  /** Days shown, counted back from today, or a fixed period. */
  readonly period: number | Period
  readonly deviceOffset?: DeviceOffset
  /** Pregnancy periods are ignored unless pregnancy mode is part of this build. */
  readonly pregnancyMode?: boolean
}

function periodStart(period: number | Period, now: number): number {
  const days =
    typeof period === 'number' ? period : Math.ceil(now / DAY) - period.startDay
  return now - (Math.max(MIN_HISTORY_DAYS, days * 2) + 2) * DAY
}

/** Reads the database and picks one source per data type, so that no dose is counted twice. */
export async function loadInput(db: AppDatabase, options: LoadOptions): Promise<LoadedInput> {
  const { now } = options
  const deviceOffset = options.deviceOffset ?? browserOffset
  const from = periodStart(options.period, now)
  const [preferences, connections, targets, allContext, tags] = await Promise.all([
    readPreferences(db),
    db.connections.toArray(),
    db.targets.toArray(),
    db.contexts.toArray(),
    db.tags.toArray(),
  ])
  const context = allContext.filter(
    (c) => options.pregnancyMode === true || (c.kind !== 'pregnancy' && c.kind !== 'afterBirth'),
  )
  const ordered = [...connections].sort((a, b) => a.createdAt - b.createdAt)
  const readAll = async <T extends DataRecord>(table: Table<DayRow<T>, string>): Promise<readonly T[]> =>
    (await Promise.all(ordered.map((c) => readRecords(table, c.id, from, now + HOUR)))).flat()
  const [allGlucose, recent, profiles, allStatus, oldModes] = await Promise.all([
    readAll(db.glucose),
    readAll(db.treatments),
    // All of them, because the profile in use may have been set long before the period.
    db.profiles.toArray(),
    readAll(db.status),
    lastingModeBefore(db, ordered.map((c) => c.id), from),
  ])
  const all = withoutDemo([
    ...allGlucose,
    ...[...oldModes, ...recent, ...profiles.filter((p) => p.time <= now + HOUR)].sort((a, b) => a.time - b.time),
    ...allStatus,
  ])
  const glucose = all.filter((r) => r.kind === 'glucose')
  const status = all.filter((r) => r.kind === 'status')
  const treatments = all.filter((r) => r.kind !== 'glucose' && r.kind !== 'status')
  const sources = chooseSources(ordered, all, preferences.mainSource)
  const picked = treatments.filter((r) => {
    const type = dataTypeOf(r.kind)
    return type === null || r.connectionId === sources[type]
  })
  const glucoseOrder = [
    ...ordered.filter((c) => c.id === sources.glucose),
    ...ordered.filter((c) => c.id !== sources.glucose),
  ]
  const readings = mergeGlucose(
    glucoseOrder.flatMap((c) => byDevice(glucose.filter((g) => g.connectionId === c.id))),
  )
  const offsets = buildOffsets(
    [...picked, ...glucose.filter((g) => g.connectionId === sources.glucose)],
    preferences.timeZone,
    from,
    now,
    deviceOffset,
  )
  const today = createClock(offsets).dayOf(now)
  const period: Period =
    typeof options.period === 'number'
      ? { startDay: today - options.period + 1, endDay: today }
      : options.period
  const boluses = valuesOf(picked, 'bolus')
  return {
    hasData: all.length > 0,
    hasOtherConcentration: boluses.some((b) => b.concentration !== 1),
    sources,
    input: {
      period,
      asOf: now,
      offsets,
      glucose: readings,
      boluses,
      carbs: valuesOf(picked, 'carbs'),
      tempBasals: valuesOf(picked, 'tempBasal'),
      profiles: buildProfiles(picked.filter((r): r is ProfileRecord => r.kind === 'profile')),
      loopModes: valuesOf(picked, 'loopMode'),
      loopStatus: status
        .filter((s) => s.connectionId === sources.loop)
        .map((s) => s.value)
        .sort((a, b) => a.time - b.time),
      events: withoutCopies(picked.filter((r) => r.kind === 'event')).map((r) => r.value),
      tempTargets: valuesOf(picked, 'tempTarget'),
      targets,
      context,
      tags,
      absorptionHours: preferences.absorptionHours,
      mealStarts: preferences.mealStarts,
      blockStarts: preferences.blockStarts,
    },
  }
}
