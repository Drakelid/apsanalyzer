import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { analyze } from '../analysis/reports'
import { DAY, HOUR, MINUTE } from '../analysis/types'
import { addDemoConnection } from './connections'
import { createDemoConnector } from './connectors/registry'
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
