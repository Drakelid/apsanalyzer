import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { TARGETS } from '../analysis/targets'
import { createBackup, restoreBackup } from './backup'
import { addConnection, addDemoConnection, editConnection } from './connections'
import { AppDatabase, readPreferences, updatePreferences } from './db'
import { readToken } from './secrets'

const PASSWORD = 'correct horse battery'
const TOKEN = 'reader-0123456789abcdef'
let source: AppDatabase
let target: AppDatabase
let count = 0

beforeEach(async () => {
  source = new AppDatabase(`backup-a${count}`)
  target = new AppDatabase(`backup-b${count++}`)
  const draft = {
    connectorId: 'nightscout', name: 'Home', url: 'https://ns.example', token: TOKEN,
    savesToken: true, importDays: 30, isDraft: false,
  } as const
  await addConnection(source, draft, 1)
  await source.targets.put({ id: 't', startDay: 5, endDay: null, targets: TARGETS.highRisk })
  await source.contexts.put({ id: 'c', kind: 'slowAbsorption', startDay: 1, endDay: null, windowHours: 6 })
  await source.tags.put({ id: 'g', kind: 'exercise', time: 9 })
  await source.dismissals.put({ key: 'L1-0', dismissedAt: 1, impactMinutes: 30, notUseful: true })
  await updatePreferences(source, { unit: 'mgdl' })
})
afterEach(async () => {
  await source.delete()
  await target.delete()
})

test('restores local information, and tokens only when they were included', async () => {
  const without = await createBackup(source, { password: PASSWORD, includeTokens: false, now: 7 })
  expect(await restoreBackup(target, without, PASSWORD)).toEqual({ kind: 'restored', missingTokens: 1 })
  expect(await target.targets.toArray()).toEqual(await source.targets.toArray())
  expect(await target.contexts.toArray()).toEqual(await source.contexts.toArray())
  expect(await target.tags.count()).toBe(1)
  expect(await target.dismissals.count()).toBe(1)
  expect(await readPreferences(target)).toMatchObject({ unit: 'mgdl', onboarded: true })
  expect((await readPreferences(source)).lastBackup).toBe(7)

  await target.connections.clear()
  const withTokens = await createBackup(source, { password: PASSWORD, includeTokens: true, now: 8 })
  expect(await restoreBackup(target, withTokens, PASSWORD)).toEqual({ kind: 'restored', missingTokens: 0 })
  const [connection] = await target.connections.toArray()
  expect(await readToken(target, connection!.id)).toBe(TOKEN)
}, 20_000)

test('leaves the address and token of a connection that already exists alone', async () => {
  const backup = await createBackup(source, { password: PASSWORD, includeTokens: true, now: 7 })
  const connection = (await source.connections.toArray())[0]!
  const moved = {
    connectorId: 'nightscout', name: 'Home', url: 'https://new.example', token: 'reader-new',
    savesToken: false, importDays: 30, isDraft: false,
  } as const
  await editConnection(source, connection, moved, 'delete')
  await restoreBackup(source, backup, PASSWORD)
  expect((await source.connections.get(connection.id))?.url).toBe('https://new.example')
  expect(await readToken(source, connection.id)).toBe('reader-new')
  expect(await source.secrets.count()).toBe(0)
}, 20_000)

test('does not remember a token that the user did not want remembered', async () => {
  const [connection] = await source.connections.toArray()
  await editConnection(source, connection!, { ...connection!, token: TOKEN, savesToken: false }, 'keep')
  const text = await createBackup(source, { password: PASSWORD, includeTokens: true, now: 7 })
  await restoreBackup(target, text, PASSWORD)
  expect(await target.secrets.count()).toBe(0)
  expect((await target.connections.toArray())[0]?.savesToken).toBe(false)
  expect(await readToken(target, connection!.id)).toBe(TOKEN)
}, 20_000)

test('does not bring demo data back next to a real source', async () => {
  await addDemoConnection(source, 'Demo', 1)
  await restoreBackup(target, await createBackup(source, { password: PASSWORD, includeTokens: false, now: 7 }), PASSWORD)
  expect((await target.connections.toArray()).map((c) => c.connectorId)).toEqual(['nightscout'])
}, 20_000)

test('shows nothing readable in the file', async () => {
  const text = await createBackup(source, { password: PASSWORD, includeTokens: true, now: 7 })
  for (const secret of [TOKEN, 'ns.example', 'slowAbsorption', 'Home']) expect(text).not.toContain(secret)
})

test('changes nothing with a wrong password or a file of another kind', async () => {
  const text = await createBackup(source, { password: PASSWORD, includeTokens: false, now: 7 })
  expect(await restoreBackup(target, text, 'another password')).toEqual({ kind: 'wrongPassword' })
  expect(await restoreBackup(target, 'hello', PASSWORD)).toEqual({ kind: 'notABackup' })
  expect(await restoreBackup(target, '{"format":"x"}', PASSWORD)).toEqual({ kind: 'notABackup' })
  expect(await target.connections.count()).toBe(0)
}, 20_000)
