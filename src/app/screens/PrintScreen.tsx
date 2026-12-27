import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { DEFAULT_CONFIG } from '../../analysis/rules/config'
import { isActiveOn, isPregnancy } from '../../analysis/targets'
import { createClock } from '../../analysis/time'
import type { HealthContext, Insight } from '../../analysis/types'
import { RangeBar } from '../charts/RangeBar'
import { DayTile } from '../charts/DayTiles'
import { PeriodPicker, usePeriod } from '../components/period'
import { DataQuality, StatList } from '../components/stats'
import { Checkbox, Field, LoadFailed, Loading, NoData, Section } from '../components/ui'
import { useAnalysis } from '../state/analysis'
import { PREGNANCY_MODE } from '../state/config'
import { db, isDismissed, useDismissals, useFormatter } from '../state/database'
import type { ReportReply } from '../state/protocol'
import { formatClock, formatDay, formatLongDay, formatPeriod, plural, type Formatter } from '../text/format'
import { CONTEXT_NAMES, contextText } from '../text/context'
import { insightText, revealsContext, TOPICS } from '../text/insights'
import { TARGET_NAMES, targetRange } from '../text/targets'
import { AgpReport } from './Reports'

const MAX_DAYS_PRINTED = 14

export function PrintScreen() {
  const { period } = usePeriod()
  const state = useAnalysis({ kind: 'report', period })
  const f = useFormatter()
  // Kept only while the screen is open, never stored.
  const [name, setName] = useState('')
  const [born, setBorn] = useState('')
  const [withContext, setWithContext] = useState(false)
  const reply = state.status === 'ready' ? state.data : null
  const hasData = reply?.report.parts.some((p) => p.metrics !== null) ?? false
  const leftOut = reply === null || withContext ? 0 : reply.report.insights.insights.filter(revealsContext).length
  return (
    <main>
      <div className="stack no-print">
        <h1 tabIndex={-1}>Report for a clinic visit</h1>
        <PeriodPicker />
        <div className="columns">
          <Field label="Name (optional)">{(ids) => <input {...ids} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Date of birth (optional)">{(ids) => <input {...ids} autoComplete="off" value={born} onChange={(e) => setBorn(e.target.value)} />}</Field>
        </div>
        <p className="small muted">Name and date of birth are not stored. The report is made on this phone and is not sent anywhere.</p>
        <Checkbox checked={withContext} onChange={setWithContext}>Include health context, such as slow absorption, illness{PREGNANCY_MODE && ' and pregnancy'}</Checkbox>
        {leftOut > 0 && <p className="small muted">{plural(leftOut, 'pattern')} that would reveal health context {leftOut === 1 ? 'is' : 'are'} left out.</p>}
        <div><button type="button" className="primary" disabled={!hasData} onClick={() => window.print()}>Print or save as PDF</button></div>
      </div>
      {state.status === 'loading' && <Loading />}
      {state.status === 'failed' && <LoadFailed />}
      {reply !== null && !hasData && <NoData />}
      {reply !== null && hasData && <PrintedReport reply={reply} f={f} name={name} born={born} withContext={withContext} />}
    </main>
  )
}

interface PrintedReportProps {
  readonly reply: ReportReply
  readonly f: Formatter
  readonly name: string
  readonly born: string
  readonly withContext: boolean
}

function PrintedReport({ reply, f, name, born, withContext }: PrintedReportProps) {
  const { report, today, newestGlucose } = reply
  const clock = createClock(reply.offsets)
  const contexts = useLiveQuery(() => db.contexts.toArray(), []) ?? []
  const relevant = contexts.filter(
    (c) => (PREGNANCY_MODE || (c.kind !== 'pregnancy' && c.kind !== 'afterBirth')) && overlaps(c, report.period),
  )
  const days = report.days.filter((d) => d.metrics !== null).slice(-MAX_DAYS_PRINTED)
  const targets = report.parts[report.parts.length - 1]!.targets
  return (
    <article>
      <div className="report-page">
        <header className="head">
          <h2>Glucose report, {formatPeriod(report.period)}</h2>
          {(name !== '' || born !== '') && <p>{[name, born].filter((t) => t !== '').join(', born ')}</p>}
          <p className="small muted">
            Made with APS Analyzer on {formatLongDay(today)} from data the user collected.
            {newestGlucose !== null && ` The newest glucose value is from ${formatDay(clock.dayOf(newestGlucose))}, ${formatClock(clock.minuteOf(newestGlucose))}.`}
            {' '}Not for treatment decisions on its own. Any change of settings should be discussed with the care team.
          </p>
        </header>
        {withContext && relevant.length > 0 && (
          <p><strong>Health context:</strong> {relevant.map((c) => `${CONTEXT_NAMES[c.kind]}, ${contextText(c)}`).join('; ')}</p>
        )}
        {report.parts.map((part) => part.metrics !== null && (
          <Section key={part.startDay} title={report.parts.length === 1 ? 'Time in range' : `Time in range, ${formatPeriod(part)}`}>
            <p className="small">
              Target range {targetRange(part.targets, f)}
              {(withContext || !isPregnancy(part.targets)) && ` (${TARGET_NAMES[part.targets.kind].toLowerCase()})`}
            </p>
            <RangeBar metrics={part.metrics} f={f} />
            <StatList metrics={part.metrics} previous={null} f={f} />
            <DataQuality metrics={part.metrics} />
          </Section>
        ))}
        <AgpReport report={report} f={f} />
      </div>
      <div className="report-page">
        <PrintedInsights insights={report.insights.insights} withContext={withContext} f={f} />
        <Section title={`Daily profiles, latest ${plural(days.length, 'day')}`}>
          <div className="day-grid">{days.map((d) => <DayTile key={d.day} day={d} targets={targets} />)}</div>
        </Section>
      </div>
    </article>
  )
}

function overlaps(context: HealthContext, period: { readonly startDay: number; readonly endDay: number }): boolean {
  return isActiveOn(context, period.startDay) || (context.startDay >= period.startDay && context.startDay <= period.endDay)
}

interface PrintedInsightsProps {
  readonly insights: readonly Insight[]
  readonly withContext: boolean
  readonly f: Formatter
}

function PrintedInsights({ insights, withContext, f }: PrintedInsightsProps) {
  const dismissals = useDismissals() ?? []
  const now = Date.now()
  const allowed = insights.filter((i) => withContext || !revealsContext(i))
  const open = allowed.filter((i) => i.category === 'urgent' || !isDismissed(i, dismissals, now))
  const shown = open.slice(0, DEFAULT_CONFIG.maxShown)
  const hidden = allowed.length - open.length
  return (
    <Section title="Patterns to discuss">
      {allowed.length === 0 && <p>No repeated pattern stands out among the checks that could be made.</p>}
      {hidden > 0 && <p className="small muted">{plural(hidden, 'pattern')} hidden by the user {hidden === 1 ? 'is' : 'are'} not shown.</p>}
      {shown.map((insight) => {
        const { title, finding } = insightText(insight, f)
        return (
          <div key={insight.key} className="insight">
            <h3>{title}</h3>
            <p>{finding}</p>
            {insight.topics.length > 0 && <p className="small muted">To review: {insight.topics.map((t) => TOPICS[t]).join(', ')}.</p>}
          </div>
        )
      })}
    </Section>
  )
}
