import Dexie, { type Collection, type Table } from 'dexie'
import { DAY } from '../analysis/types'
import type { AppDatabase, DayRow } from './db'
import {
  documentKeys,
  type DataRecord,
  type GlucoseRecord,
  type ProfileRecord,
  type RecordBatch,
  type StatusRecord,
  type TreatmentRecord,
} from './records'

/**
 * Records are stored as one row per connection and UTC day. A sensor gives 288 readings a day, and
 * browsers take almost as long to read one small row as one large, so this makes the app open
 * several times faster than with a row for each reading.
 */

const utcDay = (time: number): number => Math.floor(time / DAY)
const rowId = (connectionId: string, day: number): string => `${connectionId}|${day}`

export function rowsOf<T>(
  table: Table<DayRow<T>, string>,
  connectionId: string,
  fromDay = -Infinity,
  toDay = Infinity,
): Collection<DayRow<T>, string> {
  return table
    .where('[connectionId+day+count]')
    .between([connectionId, fromDay, Dexie.minKey], [connectionId, toDay, Dexie.maxKey], true, true)
}

type Keyed = Pick<DataRecord, 'key' | 'connectionId' | 'time'>

function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): ReadonlyMap<K, readonly T[]> {
  const groups = new Map<K, T[]>()
  for (const item of items) {
    const group = groups.get(keyOf(item))
    if (group === undefined) groups.set(keyOf(item), [item])
    else group.push(item)
  }
  return groups
}

interface Change<T> {
  readonly connectionId: string
  readonly records: readonly T[]
  readonly removed: ReadonlySet<string>
  /** Looks for older copies on every day, because the time of a record can have been edited. */
  readonly searchAll: boolean
}

async function changeRows<T extends Keyed>(
  table: Table<DayRow<T>, string>,
  { connectionId, records, removed, searchAll }: Change<T>,
): Promise<void> {
  // The last one wins when a batch holds the same record twice.
  const incoming = new Map(records.map((r) => [r.key, r]))
  const byDay = groupBy([...incoming.values()], (r) => utcDay(r.time))
  const existing = searchAll
    ? await rowsOf(table, connectionId).toArray()
    : (await table.bulkGet([...byDay.keys()].map((day) => rowId(connectionId, day)))).filter(
        (row) => row !== undefined,
      )
  const rows = new Map(existing.map((row) => [row.day, row]))
  const changed: DayRow<T>[] = []
  const emptied: string[] = []
  for (const day of new Set([...rows.keys(), ...byDay.keys()])) {
    const before = rows.get(day)?.records ?? []
    const kept = before.filter((r) => !incoming.has(r.key) && !removed.has(r.key))
    const added = byDay.get(day) ?? []
    if (added.length === 0 && kept.length === before.length) continue
    const after = [...kept, ...added].sort((a, b) => a.time - b.time)
    const id = rowId(connectionId, day)
    if (after.length === 0) emptied.push(id)
    else changed.push({ id, connectionId, day, count: after.length, records: after })
  }
  await table.bulkPut(changed)
  await table.bulkDelete(emptied)
}

const isGlucose = (r: DataRecord): r is GlucoseRecord => r.kind === 'glucose'
const isStatus = (r: DataRecord): r is StatusRecord => r.kind === 'status'
const isProfile = (r: DataRecord): r is ProfileRecord => r.kind === 'profile'
const isTreatment = (r: DataRecord): r is TreatmentRecord =>
  !isGlucose(r) && !isStatus(r) && !isProfile(r)

/** The tables that `storeBatch` writes to, for use in a transaction. */
export const dataTables = (db: AppDatabase): Table[] => [
  db.glucose,
  db.treatments,
  db.status,
  db.profiles,
]

const connectionOf = (key: string): string => key.slice(0, key.indexOf('|'))

/** Must run inside a transaction on `dataTables`. */
export async function storeBatch(db: AppDatabase, batch: RecordBatch): Promise<void> {
  const byConnection = groupBy(batch.records, (r) => r.connectionId)
  const deletedBy = groupBy(batch.deleted, connectionOf)
  const emptiedBy = groupBy(batch.emptied ?? [], connectionOf)
  for (const connectionId of new Set([...byConnection.keys(), ...deletedBy.keys(), ...emptiedBy.keys()])) {
    const records = byConnection.get(connectionId) ?? []
    const removed = new Set(deletedBy.get(connectionId))
    const common = { connectionId, removed }
    const hasDeleted = removed.size > 0
    const treatments = records.filter(isTreatment)
    const emptied = emptiedBy.get(connectionId) ?? []
    await changeRows(db.glucose, { ...common, records: records.filter(isGlucose), searchAll: hasDeleted })
    await changeRows(db.status, { ...common, records: records.filter(isStatus), searchAll: hasDeleted })
    await changeRows(db.treatments, {
      ...common,
      // An edited document can have lost its insulin or its carbs, so all of its old records go.
      removed: new Set([...removed, ...emptied, ...treatments.flatMap((r) => documentKeys(r.key))]),
      records: treatments,
      searchAll: hasDeleted || emptied.length > 0 || treatments.length > 0,
    })
    await db.profiles.bulkPut(records.filter(isProfile))
    await db.profiles.bulkDelete([...removed])
  }
}

/** Records from one connection in a time range, both ends included, oldest first. */
export async function readRecords<T extends Keyed>(
  table: Table<DayRow<T>, string>,
  connectionId: string,
  from: number,
  to: number,
): Promise<readonly T[]> {
  const rows = await rowsOf(table, connectionId, utcDay(from), utcDay(to)).toArray()
  return rows.flatMap((row) => row.records).filter((r) => r.time >= from && r.time <= to)
}

/** Time of the newest record up to the given time. */
export async function newestTime<T extends Keyed>(
  table: Table<DayRow<T>, string>,
  connectionId: string,
  until: number,
): Promise<number | null> {
  const last = await rowsOf(table, connectionId, -Infinity, utcDay(until)).last()
  const times = (last?.records ?? []).map((r) => r.time).filter((t) => t <= until)
  return times.length === 0 ? null : Math.max(...times)
}

export async function deleteRecords(db: AppDatabase, connectionId: string): Promise<void> {
  await rowsOf(db.glucose, connectionId).delete()
  await rowsOf(db.treatments, connectionId).delete()
  await rowsOf(db.status, connectionId).delete()
  await db.profiles.where('connectionId').equals(connectionId).delete()
}

/** Counts from the index alone, without reading the records. */
async function countIn<T>(table: Table<DayRow<T>, string>, connectionId: string): Promise<number> {
  const keys = (await rowsOf(table, connectionId).keys()) as unknown as readonly (readonly [string, number, number])[]
  return keys.reduce((sum, [, , count]) => sum + count, 0)
}

export interface ConnectionSummary {
  readonly records: number
  readonly newest: number | null
  readonly newestTreatment: number | null
}

export async function summarizeConnection(
  db: AppDatabase,
  connectionId: string,
): Promise<ConnectionSummary> {
  const counts = await Promise.all([
    countIn(db.glucose, connectionId),
    countIn(db.treatments, connectionId),
    countIn(db.status, connectionId),
    db.profiles.where('connectionId').equals(connectionId).count(),
  ])
  const newest = await Promise.all([
    newestTime(db.glucose, connectionId, Infinity),
    newestTime(db.treatments, connectionId, Infinity),
    newestTime(db.status, connectionId, Infinity),
  ])
  const times = newest.filter((t) => t !== null)
  return {
    records: counts.reduce((a, b) => a + b, 0),
    newest: times.length === 0 ? null : Math.max(...times),
    newestTreatment: newest[1],
  }
}
