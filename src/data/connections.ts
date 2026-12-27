import type { Table } from 'dexie'
import type { ConnectorId } from './connectors/types'
import type { AppDatabase, Connection } from './db'
import { normalizeUrl } from './nightscout/client'
import type { RecordBatch } from './records'
import { deleteToken, readToken, saveToken } from './secrets'
import { dataTables, deleteRecords, storeBatch } from './store'

export const DEFAULT_IMPORT_DAYS = 90
export const DEMO_CONNECTION_ID = 'demo'

export interface ConnectionDraft {
  readonly connectorId: ConnectorId
  readonly name: string
  readonly url: string
  readonly token: string
  /** Stops using the saved token, for a site that opens without one. */
  readonly removesToken?: boolean | undefined
  readonly savesToken: boolean
  readonly importDays: number
  readonly isDraft: boolean
}

function newConnection(id: string, draft: Omit<ConnectionDraft, 'token'>, now: number): Connection {
  return {
    id,
    connectorId: draft.connectorId,
    name: draft.name,
    url: draft.url,
    importDays: draft.importDays,
    isPaused: false,
    isDraft: draft.isDraft,
    savesToken: draft.savesToken,
    createdAt: now,
    lastSuccess: null,
    lastFailure: null,
    skipped: 0,
  }
}

export async function addConnection(
  db: AppDatabase,
  draft: ConnectionDraft,
  now: number,
): Promise<Connection> {
  const url = normalizeUrl(draft.url) ?? draft.url.trim()
  const token = draft.token.trim()
  const connection = {
    ...newConnection(crypto.randomUUID(), { ...draft, url }, now),
    usesToken: token !== '',
  }
  if (token !== '') await saveToken(db, connection.id, token, draft.savesToken)
  await db.connections.add(connection)
  return connection
}

/** A token belongs to one site. It is never used for, or sent to, another one. */
export function isSameSite(a: string, b: string): boolean {
  const [first, second] = [normalizeUrl(a), normalizeUrl(b)]
  return first !== null && second !== null && new URL(first).origin === new URL(second).origin
}

async function updateToken(
  db: AppDatabase,
  connection: Connection,
  draft: ConnectionDraft,
): Promise<void> {
  const typed = draft.token.trim()
  if (typed !== '') return saveToken(db, connection.id, typed, draft.savesToken)
  if (draft.savesToken === connection.savesToken) return
  const current = await readToken(db, connection.id)
  if (current !== null) await saveToken(db, connection.id, current, draft.savesToken)
}

/**
 * What happens to the imported data when the address changes. Records of two different sites in one
 * connection would add up insulin and carbs from both, so data is only kept for a site that moved.
 */
export type OldData = 'keep' | 'delete'

/** An empty token keeps the saved one, unless the connection moves to another site or the user removes it. */
export async function editConnection(
  db: AppDatabase,
  connection: Connection,
  draft: ConnectionDraft,
  oldData: OldData,
): Promise<void> {
  const url = normalizeUrl(draft.url) ?? draft.url.trim()
  // In this order, a failure halfway leaves no token behind that belongs to the other site.
  const keepsToken =
    isSameSite(draft.url, connection.url) && connection.usesToken !== false && draft.removesToken !== true
  if (!keepsToken) await deleteToken(db, connection.id)
  const usesToken = draft.token.trim() !== '' || keepsToken
  await db.transaction('rw', [db.connections, db.syncStates, ...dataTables(db)], async () => {
    if (url !== connection.url) {
      // Another address is another history, so the import starts again.
      await db.syncStates.delete(connection.id)
      if (oldData === 'delete') {
        await deleteRecords(db, connection.id)
        await db.connections.update(connection.id, { lastSuccess: null, skipped: 0 })
      }
    }
    await db.connections.update(connection.id, {
      name: draft.name,
      url,
      importDays: draft.importDays,
      isDraft: draft.isDraft,
      isPaused: false,
      savesToken: draft.savesToken,
      usesToken,
      lastFailure: null,
    })
  })
  await updateToken(db, connection, draft)
}

/** The tables that `removeDemo` writes to, for use in a transaction. */
export const demoTables = (db: AppDatabase): Table[] => [
  db.connections,
  db.syncStates,
  db.tags,
  db.dismissals,
  ...dataTables(db),
]

/**
 * Made-up data must never be read as the user's own, so the demo goes away when real data arrives.
 * Marks and hidden insights go with it when they can only be about the demo.
 */
export async function removeDemo(db: AppDatabase): Promise<void> {
  const connections = await db.connections.toArray()
  if (!connections.some((c) => c.id === DEMO_CONNECTION_ID)) return
  await db.connections.delete(DEMO_CONNECTION_ID)
  await db.syncStates.delete(DEMO_CONNECTION_ID)
  await deleteRecords(db, DEMO_CONNECTION_ID)
  const hadRealData = connections.some((c) => c.id !== DEMO_CONNECTION_ID && c.lastSuccess !== null)
  if (hadRealData) return
  await db.tags.clear()
  await db.dismissals.clear()
}

export async function addDemoConnection(db: AppDatabase, name: string, now: number): Promise<void> {
  const draft = {
    connectorId: 'demo',
    name,
    url: '',
    savesToken: false,
    importDays: DEFAULT_IMPORT_DAYS,
    isDraft: false,
  } as const
  await db.connections.put(newConnection(DEMO_CONNECTION_ID, draft, now))
}

export interface FileImportResult {
  readonly added: number
  readonly skipped: number
}

/** All files share one connection, so that the same file can be imported again without duplicates. */
export async function fileConnection(
  db: AppDatabase,
  name: string,
  now: number,
): Promise<Connection> {
  const existing = await db.connections.get('file')
  if (existing !== undefined) return existing
  const draft = {
    connectorId: 'file',
    name,
    url: '',
    savesToken: false,
    importDays: DEFAULT_IMPORT_DAYS,
    isDraft: false,
  } as const
  const connection = newConnection('file', draft, now)
  await db.connections.put(connection)
  return connection
}

/** Replacing is for a file that was read with the wrong columns or time zone the first time. */
export type ImportMode = 'add' | 'replace'

export async function importBatch(
  db: AppDatabase,
  connection: Connection,
  batch: RecordBatch,
  now: number,
  mode: ImportMode,
): Promise<FileImportResult> {
  await db.transaction(
    'rw',
    demoTables(db),
    async () => {
      if (batch.records.length > 0) await removeDemo(db)
      if (mode === 'replace') await deleteRecords(db, connection.id)
      await storeBatch(db, batch)
      await db.connections.update(connection.id, { lastSuccess: now, skipped: batch.skipped })
    },
  )
  return { added: batch.records.length, skipped: batch.skipped }
}
