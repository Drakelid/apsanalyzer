import 'fake-indexeddb/auto'
import { describe, expect, test } from 'vitest'
import { MINUTE } from '../../analysis/types'
import { fileConnection, importBatch } from '../connections'
import { AppDatabase } from '../db'
import { MMOL_FACTOR } from '../nightscout/mapping'
import { parseCsv } from './csv'
import { guessOrder, readTime, zoneOffset } from './dates'
import { nightscoutRecords, parseFile, suggestMapping, tableRecords, type TableFile } from './importFile'
import { countStored, storedRecords } from '../testing/stored'

const UTC = (): number => 0

function table(text: string): TableFile {
  const file = parseFile(text)
  if (file.kind !== 'table') throw new Error(`Expected a table, got ${file.kind}`)
  return file
}

describe('CSV', () => {
  test('reads quotes, line breaks in quotes and other delimiters', () => {
    expect(parseCsv('a,b\r\n"x, ""y""","1\n2"\r\n\r\n')).toEqual([['a', 'b'], ['x, "y"', '1\n2']])
    expect(parseCsv('\uFEFFa;b\n7,8;2')).toEqual([['a', 'b'], ['7,8', '2']])
  })
})

describe('dates', () => {
  test.each([
    ['2026-03-02 08:15', 'ymd'],
    ['2026-03-02T08:15:00', 'ymd'],
    ['02.03.2026 08:15', 'dmy'],
    ['02/03/2026 8.15', 'dmy'],
    ['03-02-2026 08:15 AM', 'mdy'],
    ['2026-03-02T09:15:00+01:00', 'dmy'],
    [String(Date.UTC(2026, 2, 2, 8, 15)), 'ymd'],
  ] as const)('reads %s', (text, order) => {
    expect(readTime(text, { order, offsetAt: UTC })?.time).toBe(Date.UTC(2026, 2, 2, 8, 15))
  })

  test('handles 12-hour times around noon and midnight', () => {
    const hourOf = (text: string): number =>
      new Date(readTime(text, { order: 'mdy', offsetAt: UTC })!.time).getUTCHours()
    expect([hourOf('3/2/2026 12:05 AM'), hourOf('3/2/2026 12:05 PM'), hourOf('3/2/2026 1:05 pm')]).toEqual([0, 12, 13])
  })

  test('rejects impossible dates', () => {
    for (const text of ['2026-02-31 08:00', '2026-13-01 08:00', 'soon', '', '2026-01-01 25:00']) {
      expect(readTime(text, { order: 'ymd', offsetAt: UTC })).toBeNull()
    }
  })

  test('converts local time through a daylight saving change', () => {
    const offsetAt = zoneOffset('Europe/Oslo')
    expect(readTime('2026-03-29 01:30', { order: 'ymd', offsetAt })).toEqual({
      time: Date.UTC(2026, 2, 29, 0, 30), offsetMin: 60,
    })
    expect(readTime('2026-03-29 03:30', { order: 'ymd', offsetAt })).toEqual({
      time: Date.UTC(2026, 2, 29, 1, 30), offsetMin: 120,
    })
  })

  test('works out the order of day and month', () => {
    expect(guessOrder(['13/03/2026 08:00', '14/03/2026 08:00'])).toBe('dmy')
    expect(guessOrder(['03/13/2026 08:00', '03/14/2026 08:00'])).toBe('mdy')
    expect(guessOrder(['03/01/2026 08:00', '03/02/2026 08:00', '03/03/2026 08:00'])).toBe('mdy')
    expect(guessOrder(['2026-03-01 08:00'])).toBe('ymd')
  })
})

describe('tables', () => {
  test('finds the header after an introduction line and reads decimal commas', () => {
    const file = table(
      'Glucose data;Generated;\n' +
        'Device;Device Timestamp;Historic Glucose mmol/L;Rapid-Acting Insulin (units);Carbohydrates (grams)\n' +
        'X;02-03-2026 08:00;7,8;;\nX;02-03-2026 08:10;;4;45\nX;bad date;8,0;;\nX;;;;\n',
    )
    const mapping = suggestMapping(file)
    expect(mapping).toEqual({ time: 1, glucose: 2, insulin: 3, longActing: null, carbs: 4, unit: 'mmol', order: 'dmy' })
    const batch = tableRecords('f', file, mapping, UTC)
    expect(batch.skipped).toBe(1)
    expect(batch.records.map((r) => r.kind)).toEqual(['glucose', 'bolus', 'carbs'])
    expect(batch.records[0]?.value).toMatchObject({ mgdl: 7.8 * MMOL_FACTOR })
  })

  test('reads mg/dL, and the words used outside the sensor range', () => {
    const file = table('Timestamp,Glucose Value (mg/dL)\n2026-03-02T08:00:00,Low\n2026-03-02T08:05:00,High\n2026-03-02T08:10:00,120\n')
    const { records } = tableRecords('f', file, suggestMapping(file), UTC)
    expect(records.map((r) => (r.kind === 'glucose' ? r.value.mgdl : null))).toEqual([39, 401, 120])
  })

  test('tells long-acting insulin from meal insulin in a Clarity export', () => {
    const file = table(
      'Timestamp,Event Type,Event Subtype,Insulin Value (u)\n' +
        '2026-03-02T08:00:00,Insulin,Fast-Acting,4\n2026-03-02T22:00:00,Insulin,Long-Acting,18\n',
    )
    const { records } = tableRecords('f', file, suggestMapping(file), UTC)
    expect(records.map((r) => (r.kind === 'bolus' ? r.value.isBasal : null))).toEqual([false, true])
  })

  test('reads the separate column for long-acting insulin in a LibreView export', () => {
    const file = table(
      'Device Timestamp,Non-numeric Rapid-Acting Insulin,Rapid-Acting Insulin (units),Non-numeric Long-Acting Insulin,Long-Acting Insulin Value (units)\n' +
        '02-03-2026 08:00,,4,,\n02-03-2026 22:00,,,,18\n02-03-2026 22:05,,2,,2\n',
    )
    const mapping = suggestMapping(file)
    expect(mapping).toMatchObject({ insulin: 2, longActing: 4 })
    const { records } = tableRecords('f', file, mapping, UTC)
    expect(records.map((r) => (r.kind === 'bolus' ? [r.value.units, r.value.isBasal] : null))).toEqual([
      [4, false], [18, true], [2, false], [2, true],
    ])
    expect(new Set(records.map((r) => r.key)).size).toBe(4)
  })

  test('never takes long-acting insulin for meal insulin', () => {
    const file = table('time,Long-Acting Insulin (units)\n2026-03-02 22:00,18\n')
    expect(suggestMapping(file)).toMatchObject({ insulin: null, longActing: 1 })
  })

  test('guesses the unit from the values when the header does not say', () => {
    expect(suggestMapping(table('time,glucose\n2026-03-02 08:00,6.1\n')).unit).toBe('mmol')
    expect(suggestMapping(table('time,glucose\n2026-03-02 08:00,110\n')).unit).toBe('mgdl')
  })

  test('keeps two equal doses in the same minute', () => {
    const file = table('time,insulin\n2026-03-02 08:00,1\n2026-03-02 08:00,1\n')
    expect(new Set(tableRecords('f', file, suggestMapping(file), UTC).records.map((r) => r.key)).size).toBe(2)
  })

  test('adds nothing when the same file is imported twice', async () => {
    const db = new AppDatabase('files')
    const file = table('time,glucose,carbs\n2026-03-02 08:00,110,20\n2026-03-02 08:05,112,\n')
    const connection = await fileConnection(db, 'Files', 1)
    const batch = tableRecords(connection.id, file, suggestMapping(file), UTC)
    await importBatch(db, connection, batch, 1, 'add')
    await importBatch(db, await fileConnection(db, 'Files', 2), batch, 2, 'add')
    expect(await countStored(db.glucose)).toBe(2)
    expect(await countStored(db.treatments)).toBe(1)
    expect(await db.connections.count()).toBe(1)
    await db.delete()
  })

  test('replaces earlier files when they were read with the wrong time zone', async () => {
    const db = new AppDatabase('files-replaced')
    const file = table('time,insulin\n2026-03-02 08:00,4\n')
    const connection = await fileConnection(db, 'Files', 1)
    const read = (zone: string) => tableRecords(connection.id, file, suggestMapping(file), zoneOffset(zone))
    await importBatch(db, connection, read('UTC'), 1, 'add')
    await importBatch(db, connection, read('Europe/Oslo'), 2, 'replace')
    expect((await storedRecords(db.treatments)).map((r) => r.time)).toEqual([Date.UTC(2026, 2, 2, 7)])
    await db.delete()
  })
})

describe('JSON', () => {
  test('recognises a Nightscout export', () => {
    const time = Date.UTC(2026, 2, 2)
    const file = parseFile(JSON.stringify([
      { _id: '1', type: 'sgv', sgv: 100, date: time },
      { _id: '2', eventType: 'Carbs', carbs: 20, created_at: new Date(time + MINUTE).toISOString() },
    ]))
    if (file.kind !== 'nightscout') throw new Error('Expected a Nightscout file')
    expect(nightscoutRecords('f', file).records.map((r) => r.kind)).toEqual(['glucose', 'carbs'])
  })

  test('reads other lists as a table', () => {
    const file = table(JSON.stringify([{ time: '2026-03-02T08:00:00Z', glucose: 5.5, extra: { a: 1 } }]))
    expect(file.headers).toEqual(['time', 'glucose', 'extra'])
    expect(tableRecords('f', file, suggestMapping(file), UTC).records).toHaveLength(1)
  })

  test('says when a file cannot be read', () => {
    for (const text of ['', '{', '[]', '{"a":1}', 'just text']) expect(parseFile(text).kind).toBe('unreadable')
  })
})
