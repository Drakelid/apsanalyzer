import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { analyze } from '../analysis/reports'
import { DAY, HOUR, MINUTE } from '../analysis/types'
import { addDemoConnection, fileConnection, importBatch } from './connections'
import { createDemoConnector } from './connectors/registry'
import type { Connector } from './connectors/types'
import {
  AppDatabase,
  deleteAllData,
  deletePregnancyData,
  readPreferences,
  updatePreferences,
  type Connection,
} from './db'
import { buildOffsets, buildProfiles, loadInput, mergeGlucose } from './loadInput'
import type { DataRecord } from './records'
import { dataTables, storeBatch } from './store'
import { syncConnection } from './sync'
import { countStored } from './testing/stored'

const NOW = Date.UTC(2026, 2, 31, 12)
const UTC = (): number => 0
let db: AppDatabase
let count = 0

beforeEach(() => {
  db = new AppDatabase(`load-${count++}`)
})
afterEach(() => db.delete())

function connection(id: string, createdAt: number): Connection {
  return {
    id, createdAt, connectorId: 'nightscout', name: id, url: '', importDays: 90, isPaused: false,
    isDraft: false, savesToken: false, lastSuccess: null, lastFailure: null, skipped: 0,
  }
}

function sgv(connectionId: string, time: number, mgdl = 100, device = 'a'): DataRecord {
  return {
    key: `${connectionId}|g${time}${device}`, connectionId, time, offsetMin: null,
    kind: 'glucose', value: { time, mgdl, device },
  }
}

function bolus(connectionId: string, time: number, offsetMin: number | null = null): DataRecord {
  return {
    key: `${connectionId}|b${time}`, connectionId, time, offsetMin, kind: 'bolus',
    value: { time, units: 1, type: 'manual', isBasal: false, concentration: 1 },
  }
}

function carbs(connectionId: string, time: number): DataRecord {
  return {
    key: `${connectionId}|c${time}`, connectionId, time, offsetMin: null, kind: 'carbs',
    value: { time, grams: 40, durationMs: 0 },
  }
}

type ProfileRecord = Extract<DataRecord, { kind: 'profile' }>

function profile(
  time: number,
  origin: ProfileRecord['value']['origin'],
  basal: number,
  durationMs = 0,
): ProfileRecord {
  return {
    key: `p${time}`, connectionId: 'a', time, offsetMin: null, kind: 'profile',
    value: {
      start: time, name: origin, basal: [{ startMin: 0, value: basal }], isf: [], carbRatio: [],
      isTemporary: durationMs > 0, durationMs, origin,
    },
  }
}

const store = (records: readonly DataRecord[]): Promise<void> =>
  db.transaction('rw', dataTables(db), () => storeBatch(db, { records, deleted: [], skipped: 0 }))

describe('two sources', () => {
  test('never merges insulin, and only fills gaps in glucose', async () => {
    await db.connections.bulkPut([connection('a', 1), connection('b', 2)])
    const at = (minutes: number): number => NOW - 5 * HOUR + minutes * MINUTE
    await store([
      sgv('a', at(0)), sgv('a', at(5)), sgv('a', at(60)),
      sgv('b', at(1), 200), sgv('b', at(30), 200), sgv('b', at(61), 200),
      bolus('a', at(0)), bolus('b', at(1)),
      carbs('a', at(0)), carbs('b', at(1)),
    ])
    const { input, sources } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(input.boluses).toHaveLength(1)
    expect(input.carbs).toHaveLength(1)
    expect(input.glucose.map((g) => g.mgdl)).toEqual([100, 100, 200, 100])
    expect(sources).toEqual({ glucose: 'a', insulin: 'a', carbs: 'a' })
  })

  test('uses the main source the user has chosen', async () => {
    await db.connections.bulkPut([connection('a', 1), connection('b', 2)])
    await store([bolus('a', NOW - HOUR), bolus('b', NOW - 2 * HOUR), bolus('b', NOW - 3 * HOUR)])
    await updatePreferences(db, { mainSource: { insulin: 'b' } })
    const { input } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(input.boluses).toHaveLength(2)
  })

  test('leaves a source that is no longer updated for one that is', async () => {
    await db.connections.bulkPut([connection('old', 1), connection('new', 2)])
    await store([bolus('old', NOW - 20 * DAY), bolus('new', NOW - HOUR), bolus('new', NOW - 2 * HOUR)])
    const { input, sources } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(sources.insulin).toBe('new')
    expect(input.boluses).toHaveLength(2)
  })

  test('does not switch between two sources that are both in use', async () => {
    await db.connections.bulkPut([connection('a', 1), connection('b', 2), { ...connection('paused', 0), isPaused: true }])
    await store([bolus('a', NOW - 5 * HOUR), bolus('b', NOW - HOUR), bolus('paused', NOW - HOUR)])
    expect((await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })).sources.insulin).toBe('a')
  })

  test('counts a reading sent by two apps once', () => {
    const list = (shift: number) => [0, 5, 10].map((m) => ({ time: (m + shift) * MINUTE, mgdl: 100 }))
    expect(mergeGlucose([list(0), list(1)])).toHaveLength(3)
    expect(mergeGlucose([])).toEqual([])
  })
})

describe('local time', () => {
  const HOUR_AHEAD = (): number => 60

  test('follows the offsets recorded with treatments', () => {
    const records = [bolus('a', 1000, 60), bolus('a', 2000, 60), bolus('a', 3000, 120)]
    expect(buildOffsets(records, 'records', 0, 5000, HOUR_AHEAD)).toEqual([
      { from: 1000, offsetMin: 60 },
      { from: 3000, offsetMin: 120 },
    ])
  })

  test('does not believe an offset of zero when the phone is elsewhere', () => {
    const offsets = buildOffsets([bolus('a', 1000, 0)], 'records', 0, HOUR, HOUR_AHEAD)
    expect(offsets).toEqual([{ from: 0, offsetMin: 60 }])
  })

  test('goes on with other records, or the device, once treatments have stopped', () => {
    const summer = (time: number): number => (time >= 5 * DAY ? 120 : 60)
    const treatment = bolus('a', DAY, 60)
    const change = [{ from: DAY, offsetMin: 60 }, { from: 5 * DAY, offsetMin: 120 }]
    expect(buildOffsets([treatment], 'records', 0, 10 * DAY, summer)).toEqual(change)
    const reading: DataRecord = { ...sgv('a', 5 * DAY), offsetMin: 120 }
    expect(buildOffsets([treatment, reading], 'records', 0, 10 * DAY, () => 0)).toEqual(change)
  })

  test('uses the clock of the device when asked', () => {
    const summer = (time: number): number => (time >= 5 * HOUR ? 120 : 60)
    const offsets = buildOffsets([bolus('a', 1000, 300)], 'device', 0, 10 * HOUR, summer)
    expect(offsets).toEqual([{ from: 0, offsetMin: 60 }, { from: 5 * HOUR, offsetMin: 120 }])
  })
})

describe('profile timeline', () => {
  test('prefers effective profiles, then switches, then the store', () => {
    const timeline = buildProfiles([
      profile(4 * DAY, 'store', 9),
      profile(0, 'store', 1),
      profile(DAY, 'switch', 2),
      profile(3 * DAY, 'effective', 3),
      profile(5 * DAY, 'switch', 9),
    ])
    expect(timeline.map((p) => p.basal[0]!.value)).toEqual([1, 2, 3])
  })

  test('returns to the lasting profile after a temporary switch', () => {
    const timeline = buildProfiles([profile(0, 'switch', 1), profile(DAY, 'switch', 2, HOUR)])
    expect(timeline.map((p) => [p.start, p.basal[0]!.value])).toEqual([[0, 1], [DAY, 2], [DAY + HOUR, 1]])
  })

  test('finds a profile set long before the period', async () => {
    await db.connections.put(connection('a', 1))
    await store([profile(NOW - 400 * DAY, 'switch', 1)])
    const { input } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(input.profiles).toHaveLength(1)
  })
})

describe('loop mode', () => {
  const mode = (time: number, value: 'open' | 'noInsulin', end: number | null = null): DataRecord => ({
    key: `a|m${time}`, connectionId: 'a', time, offsetMin: null, kind: 'loopMode', value: { start: time, end, mode: value },
  })

  test('finds the lasting mode set long before the period', async () => {
    await db.connections.put(connection('a', 1))
    await store([
      mode(NOW - 300 * DAY, 'open'), mode(NOW - 200 * DAY, 'noInsulin', NOW - 200 * DAY + HOUR),
      bolus('a', NOW - 100 * DAY), sgv('a', NOW - HOUR),
    ])
    const { input } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(input.loopModes).toEqual([{ start: NOW - 300 * DAY, end: null, mode: 'open' }])
  })
})

describe('demo data', () => {
  test('gives insights, and the same data every time', async () => {
    await addDemoConnection(db, 'Demo', NOW)
    const demo = (await db.connections.toArray())[0]!
    const connector = createDemoConnector(UTC)
    expect(await syncConnection(db, connector, demo, { now: NOW })).toEqual({ kind: 'done' })
    const first = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    const report = analyze(first.input)
    const rules = new Set(report.insights.insights.map((i) => i.ruleId))
    expect(rules).toContain('L1')
    expect(rules).toContain('H2')
    expect(report.parts[0]?.metrics?.coverage).toBeGreaterThan(0.95)
    expect(report.parts[0]?.metrics?.inRange).toBeGreaterThan(60)

    const records = await countStored(db.glucose)
    await db.syncStates.clear()
    await syncConnection(db, connector, demo, { now: NOW })
    expect(await countStored(db.glucose)).toBe(records)
  }, 30_000)
})

describe('demo data and real data', () => {
  const batch = (records: readonly DataRecord[]) => ({ records, deleted: [], skipped: 0 })

  async function startDemo(): Promise<void> {
    await addDemoConnection(db, 'Demo', NOW - DAY)
    await store([sgv('demo', NOW - HOUR, 200), bolus('demo', NOW - HOUR)])
    await db.tags.put({ id: 'ignoreLow-1', kind: 'ignoreLow', time: NOW - HOUR })
    await db.dismissals.put({ key: 'L1-0', dismissedAt: 1, impactMinutes: 1, notUseful: false })
  }

  test('the demo goes away when a file is imported', async () => {
    await startDemo()
    await importBatch(db, await fileConnection(db, 'Files', NOW), batch([sgv('file', NOW - HOUR, 100)]), NOW, 'add')
    expect((await db.connections.toArray()).map((c) => c.id)).toEqual(['file'])
    expect(await countStored(db.glucose)).toBe(1)
    expect(await countStored(db.treatments)).toBe(0)
    // Marks set on made-up days must not hide anything in the real ones.
    expect(await db.tags.count()).toBe(0)
    expect(await db.dismissals.count()).toBe(0)
  })

  test('the demo goes away when a real source sends its first data, but not before', async () => {
    await startDemo()
    const real = connection('real', NOW)
    await db.connections.put(real)
    const connector = (records: readonly DataRecord[]): Connector => ({
      ...createDemoConnector(UTC),
      id: 'file',
      async *fetchChanges() { yield { batch: batch(records), state: {}, progress: 1 } },
    })
    await syncConnection(db, connector([]), real, { now: NOW })
    expect(await db.connections.count()).toBe(2)
    await syncConnection(db, connector([sgv('real', NOW - HOUR, 100)]), real, { now: NOW })
    expect((await db.connections.toArray()).map((c) => c.id)).toEqual(['real'])
    expect((await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })).input.glucose.map((g) => g.mgdl)).toEqual([100])
  })

  test('made-up data is never mixed with real data', async () => {
    await startDemo()
    await db.connections.put(connection('real', NOW))
    await store([sgv('real', NOW - 2 * HOUR, 100)])
    const { input, sources } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(input.glucose.map((g) => g.mgdl)).toEqual([100])
    expect(input.boluses).toEqual([])
    expect(sources).toEqual({ glucose: 'real' })
  })

  test('marks on real days are kept when a demo is removed later', async () => {
    await startDemo()
    await db.connections.put({ ...connection('real', NOW), lastSuccess: NOW - DAY })
    await importBatch(db, await fileConnection(db, 'Files', NOW), batch([sgv('file', NOW - HOUR)]), NOW, 'add')
    expect(await db.tags.count()).toBe(1)
  })
})

describe('events', () => {
  test('counts an event that two connections have once', async () => {
    await db.connections.bulkPut([connection('a', 1), connection('b', 2)])
    const event = (id: string, time: number): DataRecord => ({
      key: `${id}|e${time}`, connectionId: id, time, offsetMin: null, kind: 'event',
      value: { time, type: 'exercise', durationMs: HOUR, notes: '' },
    })
    await store([
      event('a', NOW - 5 * HOUR), event('b', NOW - 5 * HOUR + MINUTE), event('b', NOW - HOUR),
      sgv('a', NOW - HOUR),
    ])
    const { input } = await loadInput(db, { now: NOW, period: 14, deviceOffset: UTC })
    expect(input.events.map((e) => e.time)).toEqual([NOW - 5 * HOUR, NOW - HOUR])
  })
})

describe('settings and deletion', () => {
  test('fills in defaults and keeps other settings when one changes', async () => {
    await updatePreferences(db, { unit: 'mgdl' })
    await updatePreferences(db, { absorptionHours: 5 })
    expect(await readPreferences(db)).toMatchObject({ unit: 'mgdl', absorptionHours: 5, theme: 'system' })
  })

  test('deletes pregnancy data alone', async () => {
    const base = { startDay: 1, endDay: null }
    await db.contexts.bulkPut([
      { ...base, id: '1', kind: 'pregnancy', diabetesType: 'type1', dueDay: null },
      { ...base, id: '2', kind: 'afterBirth' },
      { ...base, id: '3', kind: 'illness' },
    ])
    await db.dismissals.bulkPut(
      ['N1-5', 'L1-0'].map((key) => ({ key, dismissedAt: 1, impactMinutes: 1, notUseful: false })),
    )
    await deletePregnancyData(db)
    expect((await db.contexts.toArray()).map((c) => c.id)).toEqual(['3'])
    expect((await db.dismissals.toArray()).map((d) => d.key)).toEqual(['L1-0'])
  })

  test('deletes everything', async () => {
    await db.connections.put(connection('a', 1))
    await store([sgv('a', NOW)])
    await deleteAllData(db)
    expect(await db.connections.count()).toBe(0)
    expect(await countStored(db.glucose)).toBe(0)
  })
})
