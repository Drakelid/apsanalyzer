import { describe, expect, test } from 'vitest'
import { HOUR, MINUTE } from '../../analysis/types'
import type { DataRecord } from '../records'
import { adjustSchedule, mapDocuments, MMOL_FACTOR, type Collection } from './mapping'

const TIME = Date.UTC(2026, 2, 2, 12)
const PROFILE_JSON = JSON.stringify({
  units: 'mmol',
  basal: [
    { time: '00:00', value: 1, timeAsSeconds: 0 },
    { time: '06:00', value: 2, timeAsSeconds: 21_600 },
  ],
  sens: [{ time: '00:00', value: 3 }],
  carbratio: [{ time: '00:00', value: 10 }],
})

function map(collection: Collection, doc: Record<string, unknown>): readonly DataRecord[] {
  return mapDocuments('c', collection, [{ identifier: 'x', date: TIME, ...doc }]).records
}

function treatment(doc: Record<string, unknown>): readonly DataRecord[] {
  return map('treatments', doc)
}

describe('glucose', () => {
  test('keeps mg/dL and converts mmol/L', () => {
    const [mgdl] = map('entries', { type: 'sgv', sgv: 120, units: 'mg/dl' })
    const [mmol] = map('entries', { type: 'sgv', sgv: 6.7, units: 'mmol' })
    expect(mgdl?.value).toMatchObject({ mgdl: 120 })
    expect(mmol?.value).toMatchObject({ mgdl: 6.7 * MMOL_FACTOR })
  })

  test('ignores fingerstick readings and counts unusable ones', () => {
    const batch = mapDocuments('c', 'entries', [
      { identifier: '1', date: TIME, type: 'mbg', mbg: 100 },
      { identifier: '2', date: TIME, type: 'sgv' },
      { identifier: '3', type: 'sgv', sgv: 100 },
      { type: 'sgv', sgv: 100, date: TIME },
      'not a document',
    ])
    expect(batch.records).toEqual([])
    expect(batch.skipped).toBe(4)
  })
})

describe('unexpected text', () => {
  test('is never looked up among the properties every object has', () => {
    for (const eventType of ['constructor', 'toString', '__proto__']) {
      expect(treatment({ eventType })).toEqual([])
      const [mode] = treatment({ eventType: 'OpenAPS Offline', mode: eventType })
      expect(mode?.value).toMatchObject({ mode: 'off' })
    }
  })
})

describe('boluses', () => {
  test('tells an SMB from a correction by its type, not its event type', () => {
    const [smb] = treatment({ eventType: 'Correction Bolus', type: 'SMB', insulin: 0.3 })
    const [normal] = treatment({ eventType: 'Correction Bolus', type: 'NORMAL', insulin: 2 })
    const [old] = treatment({ eventType: 'Correction Bolus', isSMB: true, insulin: 0.3 })
    expect(smb?.value).toMatchObject({ type: 'smb' })
    expect(normal?.value).toMatchObject({ type: 'manual' })
    expect(old?.value).toMatchObject({ type: 'smb' })
  })

  test('keeps priming, basal insulin and concentration', () => {
    expect(treatment({ type: 'PRIMING', insulin: 1 })[0]?.value).toMatchObject({ type: 'priming' })
    const [basal] = treatment({ insulin: 10, isBasalInsulin: true, icfg: { concentration: 2 } })
    expect(basal?.value).toMatchObject({ isBasal: true, concentration: 2 })
  })

  test('reads an extended bolus, which has no ordinary insulin field', () => {
    // As uploaded by AAPS.
    const [extended, ...rest] = treatment({
      eventType: 'Combo Bolus', enteredinsulin: 3, splitNow: 0, splitExt: 100, relative: 1.5, duration: 120,
    })
    expect(extended).toMatchObject({ key: 'c|x', value: { units: 3, type: 'manual', durationMs: 2 * HOUR } })
    expect(rest).toEqual([])
    // As entered in Nightscout, where part of the dose is given at once.
    const parts = treatment({
      eventType: 'Combo Bolus', enteredinsulin: 5, insulin: 2, splitNow: 40, splitExt: 60, duration: 60, carbs: 30,
    })
    expect(parts.map((r) => [r.key, r.value])).toMatchObject([
      ['c|x', { units: 2 }],
      ['c|x#extended', { units: 3, durationMs: HOUR }],
      ['c|x#carbs', { grams: 30 }],
    ])
  })

  test('splits insulin and carbs from one document into two records', () => {
    const records = treatment({ eventType: 'Meal Bolus', insulin: 4, carbs: 40 })
    expect(records.map((r) => [r.kind, r.key])).toEqual([
      ['bolus', 'c|x'],
      ['carbs', 'c|x#carbs'],
    ])
  })
})

describe('other treatments', () => {
  test('reads the duration of carbs from either field', () => {
    expect(treatment({ carbs: 20, duration: 60 })[0]?.value).toMatchObject({ durationMs: HOUR })
    const [ms] = treatment({ carbs: 20, durationInMilliseconds: 2 * HOUR })
    expect(ms?.value).toMatchObject({ durationMs: 2 * HOUR })
  })

  test('uses the absolute rate of a temp basal, and keeps a cancel', () => {
    const [temp] = treatment({ eventType: 'Temp Basal', rate: 0.6, percent: -40, duration: 30 })
    expect(temp?.value).toEqual({ time: TIME, durationMs: 30 * MINUTE, rate: 0.6 })
    expect(treatment({ eventType: 'Temp Basal', duration: 0 })[0]?.value).toMatchObject({ durationMs: 0 })
    expect(treatment({ eventType: 'Temp Basal', duration: 30 })).toEqual([])
  })

  test('converts temporary targets', () => {
    const [target] = treatment({
      eventType: 'Temporary Target', targetBottom: 8, targetTop: 8, units: 'mmol', duration: 60,
    })
    expect(target?.value).toMatchObject({ low: 8 * MMOL_FACTOR, durationMs: HOUR })
  })

  test('treats a loop disabled for ten years as open-ended', () => {
    const [off] = treatment({
      eventType: 'OpenAPS Offline', mode: 'DISABLED_LOOP', duration: 5_256_000, originalDuration: 0,
    })
    expect(off?.value).toEqual({ start: TIME, end: null, mode: 'off' })
    const [hour] = treatment({
      eventType: 'OpenAPS Offline', mode: 'DISCONNECTED_PUMP', originalDuration: HOUR,
    })
    expect(hour?.value).toMatchObject({ end: TIME + HOUR, mode: 'noInsulin' })
    const [closed] = treatment({ eventType: 'OpenAPS Offline', mode: 'CLOSED_LOOP' })
    expect(closed?.value).toMatchObject({ mode: 'closed' })
  })

  test('maps therapy events and ignores unknown ones', () => {
    expect(treatment({ eventType: 'Site Change' })[0]?.value).toMatchObject({ type: 'siteChange' })
    expect(treatment({ eventType: 'Note', notes: '<b>hi</b>' })[0]?.value).toMatchObject({
      type: 'note', notes: '<b>hi</b>',
    })
    expect(treatment({ eventType: 'Something new' })).toEqual([])
  })
})

describe('profiles', () => {
  test('applies the percentage of a profile switch', () => {
    const [record] = treatment({
      eventType: 'Profile Switch', profileJson: PROFILE_JSON, percentage: 200, duration: 60,
      originalProfileName: 'Day',
    })
    expect(record?.value).toMatchObject({
      name: 'Day',
      basal: [{ startMin: 0, value: 2 }, { startMin: 360, value: 4 }],
      isf: [{ startMin: 0, value: (3 * MMOL_FACTOR) / 2 }],
      carbRatio: [{ startMin: 0, value: 5 }],
      isTemporary: true,
      durationMs: HOUR,
      origin: 'switch',
    })
  })

  test('takes an effective profile as it is, because AAPS has already applied the percentage', () => {
    const [record] = treatment({
      eventType: 'Note', profileJson: PROFILE_JSON, originalPercentage: 200, originalDuration: 0,
    })
    expect(record?.value).toMatchObject({
      basal: [{ startMin: 0, value: 1 }, { startMin: 360, value: 2 }],
      isTemporary: false,
      origin: 'effective',
    })
  })

  test('shifts a schedule around midnight', () => {
    const blocks = [{ startMin: 0, value: 1 }, { startMin: 360, value: 2 }]
    expect(adjustSchedule(blocks, 1, 2)).toEqual([
      { startMin: 0, value: 2 },
      { startMin: 120, value: 1 },
      { startMin: 480, value: 2 },
    ])
    expect(adjustSchedule(blocks, 1, 0)).toEqual(blocks)
  })

  test('reads the default profile from the profile store', () => {
    const [record] = map('profile', {
      startDate: '2026-02-01T00:00:00Z', defaultProfile: 'A', store: { A: JSON.parse(PROFILE_JSON) },
    })
    expect(record).toMatchObject({ time: Date.UTC(2026, 1, 1), value: { name: 'A', origin: 'store' } })
  })

  test('skips profiles that cannot be read', () => {
    const bad = [{ identifier: '1', date: TIME, eventType: 'Profile Switch', profileJson: '{oops' }]
    expect(mapDocuments('c', 'treatments', bad).skipped).toBe(1)
    const empty = [{ identifier: '1', date: TIME, defaultProfile: 'A', store: {} }]
    expect(mapDocuments('c', 'profile', empty).skipped).toBe(1)
  })
})

describe('loop status', () => {
  test('reads IOB and COB, and tolerates other shapes', () => {
    const [full] = map('devicestatus', {
      openaps: { iob: { iob: 1.5 }, suggested: { COB: 12 } }, uploader: 'text',
    })
    expect(full?.value).toEqual({ time: TIME, iob: 1.5, cob: 12 })
    const [enacted] = map('devicestatus', { openaps: { enacted: { IOB: 2, COB: 3 } } })
    expect(enacted?.value).toEqual({ time: TIME, iob: 2, cob: 3 })
    expect(map('devicestatus', { pump: {} })).toEqual([])
  })
})

describe('documents in general', () => {
  test('finds the time in older documents', () => {
    const batch = mapDocuments('c', 'treatments', [
      { _id: 'a', created_at: '2026-03-02T13:00:00+01:00', carbs: 10 },
      { _id: 'b', created_at: String(TIME), carbs: 10 },
      { _id: 'c', mills: TIME, carbs: 10 },
    ])
    expect(batch.records.map((r) => r.time)).toEqual([TIME, TIME, TIME])
  })

  test('reports deleted documents', () => {
    const batch = mapDocuments('c', 'treatments', [{ identifier: 'x', isValid: false, date: TIME, carbs: 5 }])
    expect(batch).toEqual({ records: [], deleted: ['c|x', 'c|x#extended', 'c|x#carbs'], emptied: [], skipped: 0 })
  })
})
