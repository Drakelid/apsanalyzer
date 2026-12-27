import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useState } from 'react'
import { DAY, MINUTE } from '../../analysis/types'
import { fileConnection, importBatch, type ImportMode } from '../../data/connections'
import { zoneOffset, type DateOrder } from '../../data/files/dates'
import {
  nightscoutRecords, parseFile, suggestMapping, tableRecords,
  type ColumnMapping, type GlucoseUnit, type ParsedFile, type TableFile,
} from '../../data/files/importFile'
import type { DataRecord, RecordBatch } from '../../data/records'
import { summarizeConnection } from '../../data/store'
import { Field, Notice, Screen, Section, Select } from '../components/ui'
import { dataChanged } from '../state/analysis'
import { db, useFormatter } from '../state/database'
import { formatClock, formatDay, formatPeriod, plural } from '../text/format'

const FILE_CONNECTION_ID = 'file'
const MAX_FILE_BYTES = 100_000_000
const MAX_FUTURE_MS = DAY

type SaveBatch = (batch: RecordBatch, mode: ImportMode) => Promise<void>

type ReadableFile = Exclude<ParsedFile, { kind: 'unreadable' }>

export function FileImport() {
  const [file, setFile] = useState<ReadableFile | null>(null)
  const [message, setMessage] = useState<{ readonly kind: 'info' | 'alert'; readonly text: string } | null>(null)

  const open = async (chosen: File | undefined): Promise<void> => {
    setFile(null)
    setMessage(null)
    if (chosen === undefined) return
    if (chosen.size > MAX_FILE_BYTES) {
      setMessage({ kind: 'alert', text: 'The file is larger than 100 MB. Export a shorter period.' })
      return
    }
    try {
      const parsed = parseFile(await chosen.text())
      if (parsed.kind === 'unreadable') {
        setMessage({ kind: 'alert', text: 'No table was found in the file. Choose a CSV or JSON export.' })
      } else setFile(parsed)
    } catch {
      setMessage({ kind: 'alert', text: 'The file could not be read.' })
    }
  }

  const save: SaveBatch = async (batch, mode) => {
    try {
      const now = Date.now()
      const connection = await fileConnection(db, 'Imported files', now)
      const result = await importBatch(db, connection, batch, now, mode)
      dataChanged()
      setFile(null)
      setMessage({ kind: 'info', text: `${plural(result.added, 'record')} imported.` })
    } catch {
      setMessage({ kind: 'alert', text: 'The data could not be saved. Storage in this browser may be full.' })
    }
  }

  return (
    <Screen
      title="Import a file"
      intro="A CSV or JSON export, for example from Nightscout, Dexcom Clarity, LibreView or Tidepool. The file is read in this browser and is not sent anywhere."
    >
      <Field label="File">
        {(ids) => <input {...ids} type="file" accept=".csv,.json,.txt,text/csv,application/json" onChange={(e) => void open(e.target.files?.[0])} />}
      </Field>
      {message !== null && (
        <Notice kind={message.kind} live>
          <p>{message.text}</p>
          {message.kind === 'info' && <p><a href="#/">Go to the overview</a></p>}
        </Notice>
      )}
      {file?.kind === 'nightscout' && <NightscoutPreview file={file} onSave={save} />}
      {file?.kind === 'table' && <TablePreview file={file} onSave={save} />}
    </Screen>
  )
}

interface NightscoutPreviewProps {
  readonly file: Extract<ParsedFile, { kind: 'nightscout' }>
  readonly onSave: SaveBatch
}

function NightscoutPreview({ file, onSave }: NightscoutPreviewProps) {
  const batch = useMemo(() => nightscoutRecords(FILE_CONNECTION_ID, file), [file])
  return <BatchPreview batch={batch} onSave={onSave} />
}

const NONE = ''
const OTHER_ZONES: readonly string[] = Intl.supportedValuesOf('timeZone')
const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
const ZONES = [...new Set([DEVICE_ZONE, ...OTHER_ZONES])].map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))

const COLUMNS = [
  { key: 'time', label: 'Date and time' },
  { key: 'glucose', label: 'Glucose' },
  { key: 'insulin', label: 'Insulin' },
  { key: 'longActing', label: 'Long-acting insulin' },
  { key: 'carbs', label: 'Carbs' },
] as const

interface TablePreviewProps {
  readonly file: TableFile
  readonly onSave: SaveBatch
}

/** The columns are guessed from their names, so the user confirms them before anything is saved. */
function TablePreview({ file, onSave }: TablePreviewProps) {
  const [mapping, setMapping] = useState<ColumnMapping>(() => suggestMapping(file))
  const [zone, setZone] = useState(DEVICE_ZONE)
  const batch = useMemo(
    () => tableRecords(FILE_CONNECTION_ID, file, mapping, zoneOffset(zone)),
    [file, mapping, zone],
  )
  const columns = [
    { value: NONE, label: 'Not in this file' },
    ...file.headers.map((h, i) => ({ value: String(i), label: h === '' ? `Column ${i + 1}` : h })),
  ]
  return (
    <>
      <Section title="Check the columns">
        <p>These were guessed from the names in the file. Correct any that are wrong.</p>
        <div className="columns">
          {COLUMNS.map(({ key, label }) => (
            <Select
              key={key}
              label={label}
              value={mapping[key] === null ? NONE : String(mapping[key])}
              options={columns}
              onChange={(v) => setMapping({ ...mapping, [key]: v === NONE ? null : Number(v) })}
            />
          ))}
          <Select<GlucoseUnit>
            label="Glucose unit in the file"
            value={mapping.unit}
            options={[{ value: 'mmol', label: 'mmol/L' }, { value: 'mgdl', label: 'mg/dL' }]}
            onChange={(unit) => setMapping({ ...mapping, unit })}
          />
          <Select<DateOrder>
            label="Order in dates"
            value={mapping.order}
            options={[
              { value: 'ymd', label: 'Year, month, day' },
              { value: 'dmy', label: 'Day, month, year' },
              { value: 'mdy', label: 'Month, day, year' },
            ]}
            onChange={(order) => setMapping({ ...mapping, order })}
          />
          <Select label="Time zone of the file" value={zone} options={ZONES} onChange={setZone} />
        </div>
      </Section>
      <BatchPreview batch={batch} onSave={onSave} />
    </>
  )
}

interface BatchPreviewProps {
  readonly batch: RecordBatch
  readonly onSave: SaveBatch
}

const SAMPLE_SIZE = 6
const LOWEST_LIKELY = 40
const HIGHEST_LIKELY = 400

function localMs({ time, offsetMin }: DataRecord): number {
  return time + (offsetMin ?? -new Date(time).getTimezoneOffset()) * MINUTE
}

const localDay = (r: DataRecord): number => Math.floor(localMs(r) / DAY)
const localMinute = (r: DataRecord): number => Math.floor((localMs(r) - localDay(r) * DAY) / MINUTE)

function BatchPreview({ batch, onSave }: BatchPreviewProps) {
  const f = useFormatter()
  const [isSaving, setIsSaving] = useState(false)
  const earlier = useLiveQuery(() => summarizeConnection(db, FILE_CONNECTION_ID), [])
  const { records, skipped } = batch
  if (records.length === 0) {
    return <Notice kind="alert"><p>With these choices, nothing in the file can be read.</p></Notice>
  }
  const describe = (r: DataRecord): string => {
    if (r.kind === 'glucose') return f.glucose(r.value.mgdl)
    if (r.kind === 'bolus') return `${r.value.units} U ${r.value.isBasal ? 'long-acting ' : ''}insulin`
    if (r.kind === 'carbs') return `${r.value.grams} g carbs`
    return 'other'
  }
  const count = (kind: DataRecord['kind']): number => records.filter((r) => r.kind === kind).length
  const days = records.reduce(
    ({ startDay, endDay }, r) => ({ startDay: Math.min(startDay, localDay(r)), endDay: Math.max(endDay, localDay(r)) }),
    { startDay: Infinity, endDay: -Infinity },
  )
  const glucose = records.flatMap((r) => (r.kind === 'glucose' ? [r.value.mgdl] : []))
  const unlikely = glucose.filter((v) => v < LOWEST_LIKELY - 1 || v > HIGHEST_LIKELY + 1).length
  const isFuture = records.some((r) => r.time > Date.now() + MAX_FUTURE_MS)
  const save = async (mode: ImportMode): Promise<void> => {
    setIsSaving(true)
    await onSave(batch, mode)
    setIsSaving(false)
  }
  const hasEarlier = earlier !== undefined && earlier.records > 0
  return (
    <Section title="What will be imported">
      <p>
        {plural(count('glucose'), 'glucose value')}, {plural(count('bolus'), 'insulin dose')} and{' '}
        {plural(count('carbs'), 'carb entry', 'carb entries')} from {formatPeriod(days)}.
        {skipped > 0 && ` ${plural(skipped, 'row')} could not be read and will be left out.`}
      </p>
      {isFuture && <Notice kind="note"><p>Some dates are in the future. Check the order of day and month.</p></Notice>}
      {glucose.length > 0 && unlikely > glucose.length / 10 && (
        <Notice kind="note"><p>Many glucose values are unlikely. Check the glucose unit and column.</p></Notice>
      )}
      <div className="table-wrap">
        <table>
          <caption className="visually-hidden">The first records as the app reads them</caption>
          <thead><tr><th scope="col">Time</th><th scope="col">Value</th></tr></thead>
          <tbody>
            {records.slice(0, SAMPLE_SIZE).map((r) => (
              <tr key={r.key}>
                <th scope="row">{formatDay(localDay(r))}, {formatClock(localMinute(r))}</th>
                <td>{describe(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasEarlier && (
        <p>
          <strong>{plural(earlier.records, 'record')} from earlier files are already here.</strong> If you
          import a file again because its columns, dates or time zone were wrong, replace the earlier files.
          Otherwise insulin and carbs are counted twice.
        </p>
      )}
      <div className="row">
        <button type="button" className="primary" disabled={isSaving || earlier === undefined} onClick={() => void save('add')}>
          {isSaving ? 'Importing…' : hasEarlier ? 'Add to earlier files' : 'Import'}
        </button>
        {hasEarlier && (
          <button type="button" disabled={isSaving} onClick={() => void save('replace')}>Replace earlier files</button>
        )}
      </div>
    </Section>
  )
}
