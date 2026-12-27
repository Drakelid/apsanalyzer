import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { addConnection, editConnection, type ConnectionDraft } from './connections'
import { AppDatabase, type Connection } from './db'
import { readToken } from './secrets'

const DRAFT: ConnectionDraft = {
  connectorId: 'nightscout', name: 'Home', url: 'https://ns.example', token: 'reader-0123456789abcdef',
  savesToken: true, importDays: 30, isDraft: false,
}
let db: AppDatabase
let connection: Connection
let count = 0

beforeEach(async () => {
  db = new AppDatabase(`connections-${count++}`)
  connection = await addConnection(db, DRAFT, 1)
})
afterEach(() => db.delete())

const edit = (change: Partial<ConnectionDraft>): Promise<void> =>
  editConnection(db, connection, { ...DRAFT, token: '', ...change }, 'keep')

test('forgets the stored token when the user no longer wants it remembered', async () => {
  await edit({ savesToken: false })
  expect(await db.secrets.count()).toBe(0)
  // It still works until the app is closed.
  expect(await readToken(db, connection.id)).toBe(DRAFT.token)
})

test('stores the token of this session when the user asks for it to be remembered', async () => {
  await edit({ savesToken: false })
  connection = (await db.connections.get(connection.id))!
  await edit({ savesToken: true })
  expect(await db.secrets.count()).toBe(1)
  expect(await readToken(db, connection.id)).toBe(DRAFT.token)
})

test('never uses the token of the old site when saving fails halfway', async () => {
  const failing = db.connections.hook('updating', () => { throw new Error('full') })
  await expect(edit({ url: 'https://other.example', token: 'reader-other' })).rejects.toThrow()
  db.connections.hook('updating').unsubscribe(failing as never)
  expect((await db.connections.get(connection.id))?.url).toBe('https://ns.example')
  expect(await readToken(db, connection.id)).not.toBe('reader-other')
})

test('never keeps a token for another site', async () => {
  await edit({ url: 'https://other.example' })
  expect(await readToken(db, connection.id)).toBeNull()
})

test('keeps the token when only the path or the name changes', async () => {
  await edit({ url: 'https://ns.example/site', name: 'Main' })
  expect(await readToken(db, connection.id)).toBe(DRAFT.token)
})
