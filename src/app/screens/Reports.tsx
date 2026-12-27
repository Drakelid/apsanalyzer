import { useState } from 'react'
import type { Episode } from '../../analysis/episodes'
import type { Metrics } from '../../analysis/metrics'
import { dayBlocks, type AnalysisReport, type BlockReport } from '../../analysis/reports'
import { isPregnancy } from '../../analysis/targets'
import { createClock, dayToIso, isInPartOfDay, weekdayOf } from '../../analysis/time'
import { AgpChart } from '../charts/AgpChart'
import { RangeBar, ThinRangeBar } from '../charts/RangeBar'
import { DayCalendar, dayPath, DayTile } from '../charts/DayTiles'
import { BasalChart, Heatmap, MealChart, OverlayChart, TrendChart } from '../charts/SmallCharts'
import { PeriodPicker, usePeriod } from '../components/period'
import { StoppedNotice } from '../components/StoppedNotice'
import { DataQuality, RangeChange, StatList } from '../components/stats'
import { LoadFailed, Loading, NoData, Notice, Screen, Section, Segments, Select } from '../components/ui'
import { useAnalysis } from '../state/analysis'
import { useFormatter, usePreferences } from '../state/database'
import { navigate, pathTo } from '../state/router'
import type { ReportReply } from '../state/protocol'
import {
  formatClock, formatDay, formatDuration, formatPercent, formatPeriod, formatUnits, plural, type Formatter,
} from '../text/format'
import { CAVEATS } from '../text/insights'
import { TARGET_NAMES, targetRange } from '../text/targets'

const REPORTS = [
  { value: 'range', label: 'Time in range' },
  { value: 'agp', label: 'Typical day (AGP)' },
  { value: 'statistics', label: 'Statistics' },
  { value: 'days', label: 'Daily profiles' },
  { value: 'overlay', label: 'Days on top of each other' },
  { value: 'heatmap', label: 'Hours and days' },
  { value: 'trends', label: 'Trends' },
  { value: 'episodes', label: 'Lows and highs' },
  { value: 'insulin', label: 'Insulin' },
  { value: 'meals', label: 'Meals' },
] as const

type ReportId = (typeof REPORTS)[number]['value']

interface ReportsProps {
  readonly report: string | undefined
}

export function Reports({ report }: ReportsProps) {
  const { period } = usePeriod()
  const state = useAnalysis({ kind: 'report', period })
  const f = useFormatter()
  const id: ReportId = REPORTS.find((r) => r.value === report)?.value ?? 'range'
  const title = REPORTS.find((r) => r.value === id)!.label
  return (
    <Screen title={title}>
      <Select<ReportId> label="Report" value={id} options={REPORTS} onChange={(next) => navigate('reports', next)} />
      <PeriodPicker />
      {state.status === 'loading' && <Loading />}
      {state.status === 'failed' && <LoadFailed />}
      {state.status === 'ready' && (
        <>
          <p className="muted">{formatPeriod(state.data.report.period)}. {coverageText(state.data.report)}</p>
          <ReportContent id={id} reply={state.data} f={f} />
        </>
      )}
    </Screen>
  )
}

function coverageText({ parts }: AnalysisReport): string {
  const known = parts.flatMap((p) => (p.metrics === null ? [] : [{ part: p, share: formatPercent(p.metrics.coverage * 100) }]))
  if (known.length === 0) return ''
  if (parts.length === 1) return `Sensor coverage ${known[0]!.share}.`
  return `Sensor coverage ${known.map(({ part, share }) => `${share} on ${formatPeriod(part)}`).join(', ')}.`
}

interface ContentProps {
  readonly report: AnalysisReport
  readonly f: Formatter
}

interface ReportContentProps {
  readonly id: ReportId
  readonly reply: ReportReply
  readonly f: Formatter
}

function ReportContent({ id, reply, f }: ReportContentProps) {
  const { report } = reply
  if (report.parts.every((p) => p.metrics === null)) return <NoData />
  const stopped = <StoppedNotice reply={reply} endDay={report.period.endDay} />
  switch (id) {
    case 'range':
      return <RangeReport report={report} f={f} />
    case 'agp':
      return <AgpReport report={report} f={f} />
    case 'statistics':
      return <StatisticsReport report={report} f={f} />
    case 'days':
      return <DaysReport report={report} />
    case 'overlay':
      return <OverlayReport report={report} f={f} />
    case 'heatmap':
      return <Heatmap days={report.days} targets={report.parts[report.parts.length - 1]!.targets} f={f} />
    case 'trends':
      return <TrendsReport report={report} f={f} />
    case 'episodes':
      return <EpisodesReport report={report} f={f} minuteOf={createClock(reply.offsets).minuteOf} />
    case 'insulin':
      return <>{stopped}<InsulinReport report={report} hasOtherConcentration={reply.hasOtherConcentration} /></>
    case 'meals':
      return <>{stopped}<MealsReport report={report} f={f} /></>
  }
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const BLOCK_NAMES: Readonly<Record<string, string>> = {
  night: 'Night', morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening',
}

function RangeReport({ report, f }: ContentProps) {
  const lastPart = report.parts[report.parts.length - 1]!
  // Only days with the same targets can be added together.
  const scope = report.parts.length > 1 && <p className="small muted">For {formatPeriod(lastPart)}, the days with your newest targets.</p>
  return (
    <>
      {report.parts.map((part) => (
        <Section key={part.startDay} title={report.parts.length === 1 ? TARGET_NAMES[part.targets.kind] : `${formatPeriod(part)}: ${TARGET_NAMES[part.targets.kind]}`}>
          <p className="muted">
            Target range {targetRange(part.targets, f)}
            {!isPregnancy(part.targets) && <>. <a href={pathTo('settings')}>Change range</a></>}
          </p>
          {part.metrics === null ? <p>No data.</p> : (
            <>
              {report.parts.length === 1 && <RangeChange metrics={part.metrics} previous={report.previous} />}
              <RangeBar metrics={part.metrics} f={f} />
              <DataQuality metrics={part.metrics} />
            </>
          )}
        </Section>
      ))}
      <Section title="By time of day">{scope}<BreakdownTable blocks={report.blocks} nameOf={(id) => BLOCK_NAMES[id] ?? id} /></Section>
      <Section title="By weekday">{scope}<BreakdownTable blocks={report.weekdays} nameOf={(id) => WEEKDAYS[Number(id)] ?? id} /></Section>
    </>
  )
}

interface BreakdownTableProps {
  readonly blocks: readonly BlockReport[]
  readonly nameOf: (id: string) => string
}

function BreakdownTable({ blocks, nameOf }: BreakdownTableProps) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Part</th>
            <th scope="col" className="number">Below</th>
            <th scope="col" className="number">In range</th>
            <th scope="col" className="number">Above</th>
          </tr>
        </thead>
        <tbody>
          {blocks.map(({ id, metrics }) => (
            <tr key={id}>
              <th scope="row">{nameOf(id)}{metrics !== null && <ThinRangeBar metrics={metrics} />}</th>
              <PercentCells metrics={metrics} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PercentCells({ metrics }: { readonly metrics: Metrics | null }) {
  return (['below', 'inRange', 'above'] as const).map((key) => (
    <td key={key} className="number">{metrics === null ? '–' : formatPercent(metrics[key])}</td>
  ))
}

export function AgpReport({ report, f }: ContentProps) {
  return report.agp.map(({ agp, targets, ...part }) => (
    <Section key={part.startDay} title={report.agp.length === 1 ? 'Typical day' : formatPeriod(part)}>
      {agp.status === 'tooLittle' ? (
        <>
          <p>A typical day needs at least 5 days of data. Here are the {plural(agp.days, 'day')} instead.</p>
          <div className="day-grid">
            {report.days.filter((d) => d.day >= part.startDay && d.day <= part.endDay && d.metrics !== null)
              .map((d) => <DayTile key={d.day} day={d} targets={targets} />)}
          </div>
        </>
      ) : (
        <>
          {agp.status === 'preliminary' && (
            <Notice kind="note"><p>Preliminary: based on {agp.days} days. 14 days or more give a dependable picture.</p></Notice>
          )}
          <AgpChart agp={agp} targets={targets} f={f} />
        </>
      )}
    </Section>
  ))
}

function StatisticsReport({ report, f }: ContentProps) {
  return report.parts.map((part) => (
    <Section key={part.startDay} title={formatPeriod(part)}>
      {part.metrics === null ? <p>No data.</p> : (
        <>
          <StatList metrics={part.metrics} previous={report.parts.length === 1 ? report.previous : null} f={f} />
          <DataQuality metrics={part.metrics} />
        </>
      )}
    </Section>
  ))
}

function DaysReport({ report }: { readonly report: AnalysisReport }) {
  return (
    <>
      <p className="small muted">The newest week is first. The number is time in range. Touch a day to open it.</p>
      <DayCalendar days={report.days} targets={report.parts[report.parts.length - 1]!.targets} />
    </>
  )
}

type DayFilter = 'all' | 'weekdays' | 'weekend'
const MAX_OVERLAY = 14

function OverlayReport({ report, f }: ContentProps) {
  const [filter, setFilter] = useState<DayFilter>('all')
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set())
  const isWeekend = (day: number): boolean => weekdayOf(day) >= 5
  const candidates = report.days
    .filter((d) => d.metrics !== null)
    .filter((d) => filter === 'all' || isWeekend(d.day) === (filter === 'weekend'))
    .slice(-MAX_OVERLAY)
  const toggle = (day: number): void =>
    setLeft((current) => new Set(current.has(day) ? [...current].filter((d) => d !== day) : [...current, day]))
  return (
    <>
      <div>
        <Segments
          label="Days"
          value={filter}
          options={[{ value: 'all', label: 'All days' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'weekend', label: 'Weekend' }]}
          onChange={setFilter}
        />
      </div>
      <OverlayChart days={candidates.filter((d) => !left.has(d.day))} targets={report.parts[report.parts.length - 1]!.targets} f={f} />
      <fieldset>
        <legend>Days in the chart, at most {MAX_OVERLAY}</legend>
        <div className="columns">
          {candidates.map((d) => (
            <div key={d.day} className="check-row">
              <label className="check">
                <input type="checkbox" checked={!left.has(d.day)} onChange={() => toggle(d.day)} />
                <span>{formatDay(d.day)}</span>
              </label>
              <a href={dayPath(d.day)}>Open<span className="visually-hidden"> {formatDay(d.day)}</span></a>
            </div>
          ))}
        </div>
      </fieldset>
    </>
  )
}

function TrendsReport({ report, f }: ContentProps) {
  if (report.weeks.length < 2) return <p>Trends need at least two whole weeks. Choose a longer period.</p>
  const changes = report.profileChanges.map((c) => c.day)
  const common = { weeks: report.weeks, changes }
  const percent = (v: number): string => `${v.toFixed(1)}%`
  return (
    <>
      {changes.length > 0 && <p className="small muted">Dashed lines mark profile changes: {report.profileChanges.map((c) => formatDay(c.day)).join(', ')}.</p>}
      <TrendChart {...common} title="Time in range, %" valueOf={(w) => w.metrics?.inRange ?? null} format={percent} />
      <TrendChart {...common} title="Time below range, %" valueOf={(w) => w.metrics?.below ?? null} format={percent} />
      <TrendChart {...common} title={`Mean glucose, ${f.unitLabel}`} valueOf={(w) => (w.metrics === null ? null : Number(f.value(w.metrics.mean)))} format={(v) => `${v} ${f.unitLabel}`} />
      <TrendChart {...common} title="Variation (CV), %" valueOf={(w) => w.metrics?.cv ?? null} format={percent} />
      <TrendChart {...common} title="Insulin per day, units" valueOf={(w) => w.insulin} format={formatUnits} />
    </>
  )
}

interface EpisodesReportProps extends ContentProps {
  readonly minuteOf: (time: number) => number
}

function EpisodesReport({ report, f, minuteOf }: EpisodesReportProps) {
  return (
    <>
      <EpisodeSection title="Lows" episodes={report.lows} extreme="lowest" f={f} minuteOf={minuteOf} />
      <EpisodeSection title="Highs" episodes={report.highs} extreme="highest" f={f} minuteOf={minuteOf} />
    </>
  )
}

interface EpisodeSectionProps {
  readonly title: string
  readonly episodes: readonly Episode[]
  readonly extreme: 'lowest' | 'highest'
  readonly f: Formatter
  readonly minuteOf: (time: number) => number
}

const SHOWN_EPISODES = 30

function EpisodeSection({ title, episodes, extreme, f, minuteOf }: EpisodeSectionProps) {
  const { blockStarts } = usePreferences()
  if (episodes.length === 0) return <Section title={title}><p>None in this period.</p></Section>
  const minutes = (from: number, to: number): number => (to - from) / 60_000
  const average = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length
  const blocks = dayBlocks(blockStarts).map(({ id, from, to }) => ({
    name: BLOCK_NAMES[id], count: episodes.filter((e) => isInPartOfDay(e.minute, from, to)).length,
  }))
  return (
    <Section title={title}>
      <dl className="stats">
        <div><dt>Episodes</dt><dd>{episodes.length}</dd></div>
        <div><dt>Average length</dt><dd>{formatDuration(average(episodes.map((e) => minutes(e.start, e.end))))}</dd></div>
        <div><dt>Average time back to range</dt><dd>{formatDuration(average(episodes.map((e) => minutes(e.extremeTime, e.end))))}<span className="note">from the {extreme} value</span></dd></div>
        <div><dt>When they start</dt><dd><span className="note">{blocks.map((b) => `${b.name} ${b.count}`).join(', ')}</span></dd></div>
      </dl>
      <div className="table-wrap">
        <table>
          <thead><tr><th scope="col">Start</th><th scope="col" className="number">Length</th><th scope="col" className="number">{extreme === 'lowest' ? 'Lowest' : 'Highest'}</th></tr></thead>
          <tbody>
            {[...episodes].reverse().slice(0, SHOWN_EPISODES).map((e) => (
              <tr key={e.start}>
                <th scope="row">
                  <a href={pathTo('day', dayToIso(e.day))}>{formatDay(e.day)}, {formatClock(minuteOf(e.start))}</a>
                  {e.possibleCompression && <span className="muted"> (possible false low)</span>}
                </th>
                <td className="number">{formatDuration(minutes(e.start, e.end))}</td>
                <td className="number">{f.value(e.extreme)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {episodes.length > SHOWN_EPISODES && <p className="small muted">The newest {SHOWN_EPISODES} are listed.</p>}
    </Section>
  )
}

interface InsulinReportProps {
  readonly report: AnalysisReport
  readonly hasOtherConcentration: boolean
}

function InsulinReport({ report, hasOtherConcentration }: InsulinReportProps) {
  const complete = report.insulin.filter((d) => d.complete)
  if (complete.length === 0) return <NoData>There are no days with complete insulin records. This needs boluses, temporary basals and a profile.</NoData>
  const average = (key: 'total' | 'basal' | 'manual' | 'smb'): number => complete.reduce((sum, d) => sum + (d[key] ?? 0), 0) / complete.length
  const total = average('total')
  const share = (key: 'basal' | 'manual' | 'smb'): string => `${formatUnits(average(key))}, ${total === 0 ? 0 : Math.round((average(key) / total) * 100)}%`
  return (
    <>
      {hasOtherConcentration && <Notice kind="note"><p>{CAVEATS.concentration}</p></Notice>}
      <Section title="Average day">
        <dl className="stats">
          <div><dt>Total daily dose</dt><dd>{formatUnits(total)}<span className="note">{plural(complete.length, 'complete day')} of {report.insulin.length}</span></dd></div>
          <div><dt>Basal</dt><dd>{share('basal')}</dd></div>
          <div><dt>Manual boluses</dt><dd>{share('manual')}</dd></div>
          <div><dt>SMB</dt><dd>{share('smb')}</dd></div>
          {report.loopShare !== null && <div><dt>Loop running</dt><dd>{formatPercent(report.loopShare * 100)}<span className="note">of the time with records in the last 14 days of the period</span></dd></div>}
        </dl>
      </Section>
      {report.basalHours.length > 0 && (
        <Section title="Delivered and scheduled basal by hour, units">
          <BasalChart hours={report.basalHours} />
          <p className="small muted">In a closed loop, flat glucose does not show that basal rates fit. The difference between delivered and scheduled insulin says more, but food and corrections affect it too.</p>
        </Section>
      )}
    </>
  )
}

const MEAL_NAMES = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', night: 'Night' } as const

function MealsReport({ report, f }: ContentProps) {
  if (report.meals.length === 0) return <NoData>There are no meals with recorded carbs in this period.</NoData>
  return report.meals.map((m) => {
    const name = MEAL_NAMES[m.period]
    const change = (value: number | null): string => (value === null ? '–' : f.glucose(value))
    return (
      <Section key={`${m.period}-${m.slow}`} title={m.slow ? `${name}, absorbed slowly` : name}>
        <MealChart meal={m} f={f} title={name.toLowerCase()} />
        <dl className="stats">
          <div><dt>Typical rise</dt><dd>{f.glucose(m.rise)}<span className="note">{m.untilNextMeal ? `${plural(m.measured, 'meal')}, until the next meal` : `${m.measured} of ${plural(m.meals, 'meal')}, those without other food nearby or a treated low`}</span></dd></div>
          <div><dt>Time to peak</dt><dd>{formatDuration(m.peakAfterMin)}</dd></div>
          <div><dt>1 hour after</dt><dd>{change(m.at60)}</dd></div>
          <div><dt>2 hours after</dt><dd>{change(m.at120)}</dd></div>
          <div><dt>Later second rise</dt><dd>{f.glucose(m.lateRise)}<span className="note">after three hours</span></dd></div>
        </dl>
      </Section>
    )
  }).concat(
    <p key="note" className="small muted">Each meal is only followed until the next one, so values after several hours can come from fewer meals. The curve shows the middle value of all meals at each time. Single meals peak at different times, so its peak can differ from the typical rise and time to peak.</p>,
  )
}
