import type { Table } from 'dexie'
import type { DayRow } from '../db'

/** Every record in a table, whichever day it is stored under. */
export async function storedRecords<T>(table: Table<DayRow<T>, string>): Promise<readonly T[]> {
  return (await table.toArray()).flatMap((row) => row.records)
}

export async function countStored<T>(table: Table<DayRow<T>, string>): Promise<number> {
  return (await storedRecords(table)).length
}
