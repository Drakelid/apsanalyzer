import { useLiveQuery } from 'dexie-react-hooks'
import { createClock, dayFromIso, dayToIso } from '../../analysis/time'
import type { DayDetail } from '../../analysis/reports'
import type { TagKind, UserTag } from '../../analysis/types'
import { DayCharts } from '../charts/DayCharts'
import { RangeBar } from '../charts/RangeBar'
import { StoppedNotice } from '../components/StoppedNotice'
import { DateField } from '../components/DateField'
import { NextIcon, PreviousIcon } from '../components/icons'
import { Checkbox, LoadFailed, Loading, NoData, Screen, Section } from '../components/ui'
import { dataChanged, useAnalysis } from '../state/analysis'
import { db, useConnections, useFormatter } from '../state/database'
import { navigate, pathTo } from '../state/router'
import type { DayReply } from '../state/protocol'
import { earliestDay, todayHere } from '../state/today'
import { formatClock, formatDuration, formatLongDay, formatUnits, type Formatter } from '../text/format'
import { DATA_TYPES } from '../text/insights'
import { DayTags } from '../components/DayTags'

interface DayScreenProps {
  readonly iso: string | undefined
}

export function DayScreen({ iso }: DayScreenProps) {
  const asked = iso === undefined ? NaN : dayFromIso(iso)
  const day = asked >= earliestDay() && asked <= todayHere() ? asked : todayHere()
  const state = useAnalysis({ kind: 'day', day })
  const f = useFormatter()
  const isToday = day >= todayHere()
  return (
    <Screen
      title={formatLongDay(day)}
      controls={
        <nav className="day-nav" aria-label="Choose day">
          <a className="button square" href={pathTo('day', dayToIso(day - 1))}>
            <PreviousIcon /><span className="visually-hidden">Day before</span>
          </a>
          <DateField label="Go to" hidesLabel value={day} onChange={(next) => navigate('day', dayToIso(next))} />
          {/* Stays in place on the last day, so that the focus on it is not lost. */}
          <a
            className="button square"
            role="link"
            href={isToday ? undefined : pathTo('day', dayToIso(day + 1))}
            aria-disabled={isToday || undefined}
            tabIndex={isToday ? -1 : undefined}
          >
            <NextIcon /><span className="visually-hidden">Day after</span>
          </a>
        </nav>
      }
    >
      {state.status === 'loading' && <Loading />}
      {state.status === 'failed' && <LoadFailed />}
      {state.status === 'ready' && <DayContent reply={state.data} f={f} />}
    </Screen>
  )
}

const tagId = (kind: TagKind, time: number): string => `${kind}-${time}`

async function setTag(kind: TagKind, time: number, isSet: boolean): Promise<void> {
  if (isSet) await db.tags.put({ id: tagId(kind, time), kind, time })
  else await db.tags.delete(tagId(kind, time))
  dataChanged()
}

interface DayContentProps {
  readonly reply: DayReply
  readonly f: Formatter
}

const EVENT_NAMES = {
  siteChange: 'Infusion site changed',
  sensorChange: 'Sensor changed',
  insulinChange: 'Insulin changed',
  exercise: 'Exercise',
  note: 'Note',
  other: 'Other',
} as const

interface DayEvent {
  readonly time: number
  readonly text: string
}

function bolusText({ type, isBasal, units, durationMs = 0 }: DayDetail['boluses'][number]): string {
  const name = type === 'priming' ? 'Priming' : isBasal ? 'Basal injection' : durationMs > 0 ? 'Extended bolus' : 'Bolus'
  return `${name} ${formatUnits(units)}${durationMs > 0 ? ` over ${formatDuration(durationMs / 60_000)}` : ''}`
}

/** Everything that was recorded on the day except automatic boluses, in order of time. */
function dayEvents(detail: DayDetail, f: Formatter): readonly DayEvent[] {
  const { boluses, carbs, events, tempTargets } = detail
  return [
    ...boluses.filter((b) => b.type !== 'smb').map((b) => ({ time: b.time, text: bolusText(b) })),
    ...carbs.map((c) => ({
      time: c.time,
      text: `${Math.round(c.grams)} g carbs${c.durationMs > 0 ? ` over ${formatDuration(c.durationMs / 60_000)}` : ''}`,
    })),
    ...events.map((e) => ({ time: e.time, text: `${EVENT_NAMES[e.type]}${e.notes === '' ? '' : `: ${e.notes}`}` })),
    ...tempTargets.filter((t) => t.durationMs > 0).map((t) => ({
      time: t.time,
      text: `Temporary target ${f.glucose((t.low + t.high) / 2)} for ${formatDuration(t.durationMs / 60_000)}`,
    })),
  ].sort((a, b) => a.time - b.time)
}

function DayContent({ reply, f }: DayContentProps) {
  const { detail, offsets, sources } = reply
  const { minuteOf } = createClock(offsets)
  const connections = useConnections() ?? []
  const tags = useLiveQuery(() => db.tags.toArray(), []) ?? []
  const has = (kind: TagKind, time: number): boolean => tags.some((t: UserTag) => t.id === tagId(kind, time))
  if (detail.samples.length === 0 && detail.boluses.length === 0 && detail.carbs.length === 0) {
    return <NoData>There is no data for this day.</NoData>
  }
  const time = (t: number): string => formatClock(minuteOf(t))
  const { insulin, metrics } = detail
  const smbs = detail.boluses.filter((b) => b.type === 'smb')
  const events = dayEvents(detail, f)
  return (
    <>
      <StoppedNotice reply={reply} endDay={detail.day} />
      <DayCharts detail={detail} minuteOf={minuteOf} f={f} />
      {metrics !== null && <Section title="Time in range"><RangeBar metrics={metrics} f={f} showsTime={false} /></Section>}
      {insulin !== null && insulin.total > 0 && (
        <Section title="Insulin">
          <dl className="stats">
            <div><dt>Total</dt><dd>{formatUnits(insulin.total)}{!insulin.complete && <span className="note">{insulin.basal === null ? 'Without basal, which is not known' : 'Day not complete'}</span>}</dd></div>
            <div><dt>Basal</dt><dd>{insulin.basal === null ? 'Not known' : formatUnits(insulin.basal)}</dd></div>
            <div><dt>Manual boluses</dt><dd>{formatUnits(insulin.manual)}</dd></div>
            <div><dt>SMB</dt><dd>{formatUnits(insulin.smb)}</dd></div>
          </dl>
        </Section>
      )}
      {detail.meals.length > 0 && (
        <Section title="Meals">
          <p className="small muted">
            Mark a meal that did not go as usual. Meals with nausea or vomiting are left out of insights.
          </p>
          <ul className="items">
            {detail.meals.map((m) => (
              <li key={m.time}>
                <p><strong>{time(m.time)}</strong> {Math.round(m.grams)} g carbs{m.bolusAt !== null && `, main bolus at ${time(m.bolusAt)}`}</p>
                <div className="marks">
                  <Checkbox checked={has('slowMeal', m.time)} onChange={(on) => void setTag('slowMeal', m.time, on)}>Absorbed slowly</Checkbox>
                  <Checkbox checked={has('nausea', m.time)} onChange={(on) => void setTag('nausea', m.time, on)}>Nausea or vomiting</Checkbox>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {detail.lows.length > 0 && (
        <Section title="Lows">
          <ul className="items">
            {detail.lows.map((e) => (
              <li key={e.start}>
                <p>
                  <strong>{time(e.start)}</strong> for {formatDuration((e.end - e.start) / 60_000)}, lowest {f.glucose(e.extreme)}
                  {e.possibleCompression && '. This could be a false reading from lying on the sensor, but it can also be real. Leave it out only if you know that it was false.'}
                </p>
                <Checkbox checked={has('ignoreLow', e.start)} onChange={(on) => void setTag('ignoreLow', e.start, on)}>Leave out of insights</Checkbox>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <DayTags detail={detail} minuteOf={minuteOf} tags={tags} onChange={setTag} />
      <Section title="Events">
        {events.length + smbs.length === 0 ? <p className="muted">Nothing was recorded.</p> : (
          <ul className="log">
            {events.map((e, i) => <li key={i}><strong>{time(e.time)}</strong> <span>{e.text}</span></li>)}
            {smbs.length > 0 && <li className="total">{smbs.length} SMB, {formatUnits(smbs.reduce((sum, b) => sum + b.units, 0))} in total</li>}
          </ul>
        )}
        {connections.length > 1 && (
          <p className="small muted">
            Sources: {Object.entries(sources).map(([type, id]) => `${DATA_TYPES[type as keyof typeof DATA_TYPES]} from ${connections.find((c) => c.id === id)?.name ?? 'a removed connection'}`).join(', ')}.
            Gaps in glucose are filled from other connections.
          </p>
        )}
      </Section>
    </>
  )
}
