import { useLiveQuery } from 'dexie-react-hooks'
import { DEFAULT_CONFIG } from '../../analysis/rules/config'
import type { AnalysisReport } from '../../analysis/reports'
import { isPregnancy } from '../../analysis/targets'
import { weekdayOf } from '../../analysis/time'
import type { DayNumber } from '../../analysis/types'
import { DAY } from '../../analysis/types'
import { CheckList, InsightCard, VeryLowNotice } from '../components/insights'
import { PeriodPicker, usePeriod } from '../components/period'
import { StoppedNotice } from '../components/StoppedNotice'
import { DataQuality, RangeChange, StatList } from '../components/stats'
import { LoadFailed, Loading, NO_INTRO_YET, NoData, Notice, Screen, Section } from '../components/ui'
import { AgpChart } from '../charts/AgpChart'
import { RangeSummary, RangeTable } from '../charts/RangeBar'
import { AfterBirthReminder, InsulinCheckNotice } from '../components/PregnancyInformation'
import { useAnalysis } from '../state/analysis'
import { PREGNANCY_MODE } from '../state/config'
import {
  changePreferences,
  db,
  isDismissed,
  useConnections,
  useDismissals,
  useFormatter,
  usePreferences,
} from '../state/database'
import type { ReportReply } from '../state/protocol'
import { pathTo } from '../state/router'
import { useSyncStatus } from '../state/sync'
import { formatDay, formatPercent, formatPeriod, plural, signedPoints, type Formatter } from '../text/format'
import { CAVEATS, ILLNESS_ADVICE, insightText, nothingFoundText } from '../text/insights'
import { targetRange } from '../text/targets'

const BACKUP_DAYS = 60

export function Overview() {
  const { period } = usePeriod()
  const state = useAnalysis({ kind: 'report', period })
  const f = useFormatter()
  return (
    <Screen
      title="Overview"
      intro={state.status === 'ready' ? formatPeriod(state.data.report.period) : NO_INTRO_YET}
      controls={<PeriodPicker />}
    >
      {state.status === 'loading' && <Loading />}
      {state.status === 'failed' && <LoadFailed />}
      {state.status === 'ready' && <OverviewContent reply={state.data} f={f} />}
    </Screen>
  )
}

function OverviewContent({ reply, f }: { readonly reply: ReportReply; readonly f: Formatter }) {
  const { report } = reply
  return (
    <>
      <UrgentInsights report={report} f={f} />
      {PREGNANCY_MODE && <AfterBirthReminder />}
      {PREGNANCY_MODE && <InsulinCheckNotice report={report.insights} />}
      <ConnectionNotice />
      <VeryLowNotice report={report} f={f} />
      <StoppedNotice reply={reply} endDay={report.period.endDay} />
      <IllnessNotice />
      <Figures reply={reply} f={f} />
    </>
  )
}

function Figures({ reply, f }: { readonly reply: ReportReply; readonly f: Formatter }) {
  const { progress } = useSyncStatus()
  const { report, today, hasOtherConcentration } = reply
  const part = report.parts.findLast((p) => p.metrics !== null)
  if (part?.metrics == null) {
    return Object.keys(progress).length > 0
      ? <Loading text="Importing your data." />
      : <NoData>There is no glucose data for this period yet.</NoData>
  }
  const { metrics, targets } = part
  return (
    <>
      <section className="hero" aria-label="Time in range">
        <div className="stack">
          <p className="hero-figure">
            <strong>{formatPercent(metrics.inRange)}</strong>
            <span>
              in range<br />
              <span className="muted small">{targetRange(targets, f)}</span>
              {!isPregnancy(targets) && <><br /><a className="small" href={pathTo('settings')}>Change range</a></>}
            </span>
          </p>
          <RangeChange metrics={metrics} previous={report.previous} />
          {report.parts.length > 1 && (
            <p className="small muted">
              Your targets changed in this period. These figures are for {formatPeriod(part)}.{' '}
              <a href={pathTo('reports', 'range')}>See each part</a>
            </p>
          )}
        </div>
        <RangeSummary metrics={metrics} />
      </section>
      <DataQuality metrics={metrics} />
      <InsightList report={report} f={f} />
      <WeeklySummary today={today} f={f} />
      <div className="split">
        <TypicalDay report={report} startDay={part.startDay} f={f} />
        <Section title="Time in each range">
          <RangeTable metrics={metrics} f={f} />
        </Section>
      </div>
      <Section title="Key figures">
        <StatList metrics={metrics} previous={report.previous} f={f} />
        {hasOtherConcentration && <p className="small muted">{CAVEATS.concentration}</p>}
      </Section>
      <BackupReminder />
    </>
  )
}

interface TypicalDayProps extends ReportProps {
  /** First day of the part of the period that the figures are for. */
  readonly startDay: DayNumber
}

function TypicalDay({ report, startDay, f }: TypicalDayProps) {
  const part = report.agp.find((p) => p.startDay === startDay)
  if (part === undefined || part.agp.status === 'tooLittle') return null
  return (
    <Section title="Typical day">
      <AgpChart agp={part.agp} targets={part.targets} f={f} isBrief />
      <p><a href={pathTo('reports', 'agp')}>Open the report</a></p>
    </Section>
  )
}

interface ReportProps {
  readonly report: AnalysisReport
  readonly f: Formatter
}

function UrgentInsights({ report, f }: ReportProps) {
  const { acknowledged } = usePreferences()
  const urgent = report.insights.insights.filter((i) => i.category === 'urgent' && !acknowledged.includes(i.key))
  return urgent.map((insight) => {
    const { title, finding } = insightText(insight, f)
    return (
      <Notice key={insight.key} kind="alert">
        <h2>{title}</h2>
        <p>{finding}</p>
        <div className="row">
          <a className="button" href={pathTo('insight', insight.key)}>See the days</a>
          <button type="button" onClick={() => void changePreferences({ acknowledged: [...acknowledged, insight.key] })}>
            I have read this
          </button>
        </div>
      </Notice>
    )
  })
}

function InsightList({ report, f }: ReportProps) {
  const dismissals = useDismissals()
  if (dismissals === undefined) return null
  const now = Date.now()
  const all = report.insights.insights.filter((i) => i.category !== 'urgent')
  const open = all.filter((i) => !isDismissed(i, dismissals, now))
  const shown = open.slice(0, DEFAULT_CONFIG.maxShown)
  const more = open.slice(DEFAULT_CONFIG.maxShown)
  const hidden = all.length - open.length
  return (
    <Section title="What stands out">
      <p className="small muted">Based on the last 14 days of the period.</p>
      <div>
        {shown.map((insight) => <InsightCard key={insight.key} insight={insight} f={f} />)}
      </div>
      {all.length === 0 && <p>{nothingFoundText(report.insights.results)}</p>}
      {more.length > 0 && (
        <details>
          <summary>{more.length} more</summary>
          {more.map((insight) => <InsightCard key={insight.key} insight={insight} f={f} />)}
        </details>
      )}
      {report.ignoredLows > 0 && (
        <p className="small muted">
          {plural(report.ignoredLows, 'low')} left out by you in these 14 days. <a href={pathTo('reports', 'episodes')}>See all lows</a>
        </p>
      )}
      {hidden > 0 && (
        <p className="small muted">
          {hidden} hidden by you for 14 days. <a href={pathTo('insight', all.find((i) => !open.includes(i))?.key ?? '')}>Open the first one</a>
        </p>
      )}
      <CheckList report={report.insights} />
    </Section>
  )
}

/** An entry that was never ended would quietly stop the insights. */
function IllnessNotice() {
  const contexts = useLiveQuery(() => db.contexts.toArray(), [])
  const open = contexts?.find((c) => c.kind === 'illness' && c.endDay === null)
  if (open === undefined) return null
  return (
    <Notice>
      <p>
        You have marked that you are ill since {formatDay(open.startDay)}. These days are left out of the insights
        until you end it. <a href={pathTo('context')}>Go to Health context</a>
      </p>
      <p>{ILLNESS_ADVICE}</p>
    </Notice>
  )
}

function ConnectionNotice() {
  const connections = useConnections()
  const { needsToken } = useSyncStatus()
  const problems = (connections ?? []).filter(
    (c) => !c.isPaused && (c.lastFailure !== null || needsToken.includes(c.id)),
  )
  if (problems.length === 0) return null
  return (
    <Notice kind="note">
      {problems.map((c) => (
        <p key={c.id}>
          {needsToken.includes(c.id) ? `${c.name} needs its access token again.` : `${c.name} could not be synced.`}{' '}
          <a href={pathTo('connections', c.id)}>Check the connection</a>
        </p>
      ))}
    </Notice>
  )
}

interface WeeklySummaryProps {
  readonly today: DayNumber
  readonly f: Formatter
}

/** Shown the first time the app is opened each week, until it is closed. */
function WeeklySummary({ today, f }: WeeklySummaryProps) {
  const { weeklySeen } = usePreferences()
  const monday = today - weekdayOf(today)
  if (weeklySeen !== null && weeklySeen >= monday) return null
  return <WeeklyCard monday={monday} f={f} />
}

function WeeklyCard({ monday, f }: { readonly monday: DayNumber; readonly f: Formatter }) {
  const state = useAnalysis({ kind: 'report', period: { startDay: monday - 7, endDay: monday - 1 } })
  if (state.status !== 'ready') return null
  const { report } = state.data
  const metrics = report.parts.length === 1 ? report.parts[0]?.metrics : null
  if (metrics == null) return null
  const change = report.previous === null ? null : metrics.inRange - report.previous.inRange
  return (
    <Notice>
      <div className="closable">
        <div>
          <h2>Last week, {formatPeriod(report.period)}</h2>
          <p>
            {formatPercent(metrics.inRange)} in range
            {change !== null && ` (${signedPoints(change)} from the week before)`}, mean{' '}
            {f.glucose(metrics.mean)}, {report.lows.length === 1 ? '1 low' : `${report.lows.length} lows`}.
          </p>
        </div>
        <button type="button" className="plain" onClick={() => void changePreferences({ weeklySeen: monday })}>
          Close<span className="visually-hidden"> the weekly summary</span>
        </button>
      </div>
    </Notice>
  )
}

function BackupReminder() {
  const { lastBackup } = usePreferences()
  const connections = useConnections()
  const hasOwnSource = connections?.some((c) => c.connectorId === 'nightscout') ?? false
  if (!hasOwnSource || (lastBackup !== null && Date.now() - lastBackup < BACKUP_DAYS * DAY)) return null
  return (
    <p className="small muted">
      {lastBackup === null ? 'You have no backup of your settings.' : 'Your backup is more than 60 days old.'}{' '}
      The browser can delete this app’s data. <a href="#/settings">Save a backup</a>
    </p>
  )
}
