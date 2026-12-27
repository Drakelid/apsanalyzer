import { DEFAULT_CONFIG } from '../../analysis/rules/config'
import type { AnalysisReport } from '../../analysis/reports'
import { weekdayOf } from '../../analysis/time'
import type { DayNumber } from '../../analysis/types'
import { DAY } from '../../analysis/types'
import { CheckList, InsightCard } from '../components/insights'
import { PeriodPicker, usePeriod } from '../components/period'
import { DataQuality, RangeChange, StatList } from '../components/stats'
import { LoadFailed, Loading, NoData, Notice, Screen, Section } from '../components/ui'
import { RangeBar } from '../charts/RangeBar'
import { AfterBirthReminder, InsulinCheckNotice } from '../components/PregnancyInformation'
import { useAnalysis } from '../state/analysis'
import { PREGNANCY_MODE } from '../state/config'
import {
  changePreferences,
  isDismissed,
  useConnections,
  useDismissals,
  useFormatter,
  usePreferences,
} from '../state/database'
import type { ReportReply } from '../state/protocol'
import { pathTo } from '../state/router'
import { useSyncStatus } from '../state/sync'
import { formatPercent, formatPeriod, signed, type Formatter } from '../text/format'
import { CAVEATS, insightText } from '../text/insights'
import { targetRange } from '../text/targets'

const BACKUP_DAYS = 60

export function Overview() {
  const { period } = usePeriod()
  const state = useAnalysis({ kind: 'report', period })
  const f = useFormatter()
  return (
    <Screen title="Overview" intro={state.status === 'ready' ? formatPeriod(state.data.report.period) : undefined}>
      <PeriodPicker />
      {state.status === 'loading' && <Loading />}
      {state.status === 'failed' && <LoadFailed />}
      {state.status === 'ready' && <OverviewContent reply={state.data} f={f} />}
    </Screen>
  )
}

const VERY_LOW_LIMIT = 1

function OverviewContent({ reply, f }: { readonly reply: ReportReply; readonly f: Formatter }) {
  const { report } = reply
  return (
    <>
      <UrgentInsights report={report} f={f} />
      {PREGNANCY_MODE && <AfterBirthReminder />}
      {PREGNANCY_MODE && <InsulinCheckNotice report={report.insights} />}
      <ConnectionNotice />
      {report.veryLow !== null && report.veryLow > VERY_LOW_LIMIT && (
        <Notice kind="alert">
          <p>
            You spent {report.veryLow.toFixed(1)}% of the time below {f.glucose(54)}. The recommended limit
            is {VERY_LOW_LIMIT}%. Contact your care team about it.
          </p>
        </Notice>
      )}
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
        <RangeBar metrics={metrics} f={f} />
      </section>
      <DataQuality metrics={metrics} />
      <WeeklySummary today={today} f={f} />
      <InsightList report={report} f={f} />
      <Section title="Key figures">
        <StatList metrics={metrics} previous={report.previous} f={f} />
        {hasOtherConcentration && <p className="small muted">{CAVEATS.concentration}</p>}
      </Section>
      <BackupReminder />
    </>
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
  const hidden = all.length - open.length
  return (
    <Section title="What stands out">
      <p className="small muted">Based on the last 14 days of the period.</p>
      <div>
        {shown.map((insight) => <InsightCard key={insight.key} insight={insight} f={f} />)}
      </div>
      {all.length === 0 && <p>No repeated pattern stands out among the checks that could be made.</p>}
      {open.length > shown.length && (
        <p className="small muted">{open.length - shown.length} less important not shown.</p>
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
      <h2>Last week, {formatPeriod(report.period)}</h2>
      <p>
        {formatPercent(metrics.inRange)} in range
        {change !== null && ` (${signed(change)} percentage points from the week before)`}, mean{' '}
        {f.glucose(metrics.mean)}, {report.lows.length === 1 ? '1 low' : `${report.lows.length} lows`}.
      </p>
      <div>
        <button type="button" onClick={() => void changePreferences({ weeklySeen: monday })}>Close</button>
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
