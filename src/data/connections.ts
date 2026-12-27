import type { ConnectorId } from './connectors/types'
import type { AppDatabase, Connection } from './db'
import { normalizeUrl } from './nightscout/client'
import type { RecordBatch } from './records'
import { deleteToken, readToken, saveToken } from './secrets'
import { dataTables, storeBatch } from './store'

export const DEFAULT_IMPORT_DAYS = 90
export const DEMO_CONNECTION_ID = 'demo'

export interface ConnectionDraft {
  readonly connectorId: ConnectorId
  readonly name: string
  readonly url: string
  readonly token: string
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
  const connection = newConnection(crypto.randomUUID(), { ...draft, url }, now)
  await saveToken(db, connection.id, draft.token.trim(), draft.savesToken)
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
  if (!isSameSite(draft.url, connection.url)) return deleteToken(db, connection.id)
  if (draft.savesToken === connection.savesToken) return
  const current = await readToken(db, connection.id)
  if (current !== null) await saveToken(db, connection.id, current, draft.savesToken)
}

/** An empty token keeps the one that is already saved, unless the connection moves to another site. */
export async function editConnection(
  db: AppDatabase,
  connection: Connection,
  draft: ConnectionDraft,
): Promise<void> {
  const url = normalizeUrl(draft.url) ?? draft.url.trim()
  await updateToken(db, connection, draft)
  await db.transaction('rw', db.connections, db.syncStates, async () => {
    // Another address is another history, so the import starts again.
    if (url !== connection.url) await db.syncStates.delete(connection.id)
    await db.connections.update(connection.id, {
      name: draft.name,
      url,
      importDays: draft.importDays,
      isDraft: draft.isDraft,
      isPaused: false,
      savesToken: draft.savesToken,
      lastFailure: null,
    })
  })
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

export async function importBatch(
  db: AppDatabase,
  connection: Connection,
  batch: RecordBatch,
  now: number,
): Promise<FileImportResult> {
  await db.transaction(
    'rw',
    [db.connections, ...dataTables(db)],
    async () => {
      await storeBatch(db, batch)
      await db.connections.update(connection.id, { lastSuccess: now, skipped: batch.skipped })
    },
  )
  return { added: batch.records.length, skipped: batch.skipped }
}
