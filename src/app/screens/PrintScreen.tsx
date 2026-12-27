import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { DEFAULT_CONFIG } from '../../analysis/rules/config'
import { isActiveOn, isPregnancy } from '../../analysis/targets'
import { createClock } from '../../analysis/time'
import type { AnalysisReport } from '../../analysis/reports'
import type { HealthContext, Insight } from '../../analysis/types'
import { CONFIDENCE, VeryLowNotice } from '../components/insights'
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
import { CAVEATS, caveatsFor, insightText, nothingFoundText, openChecks, revealsContext, safetyText, TOPICS, treatmentsStoppedText } from '../text/insights'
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
  const stopped = treatmentsStoppedText(reply.treatmentsStoppedAt, clock, report.period.endDay)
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
            {stopped !== null && ` ${stopped}`}
            {' '}Not for treatment decisions on its own. Any change of settings should be discussed with the care team.
          </p>
        </header>
        {withContext && relevant.length > 0 && (
          <p><strong>Health context:</strong> {relevant.map((c) => `${CONTEXT_NAMES[c.kind]}, ${contextText(c)}`).join('; ')}</p>
        )}
        <VeryLowNotice report={report} f={f} />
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
        <PrintedInsights report={report} withContext={withContext} f={f} />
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
  readonly report: AnalysisReport
  readonly withContext: boolean
  readonly f: Formatter
}

/** The reader must be able to tell nothing found from something left out or not checked. */
function PrintedInsights({ report, withContext, f }: PrintedInsightsProps) {
  const dismissals = useDismissals() ?? []
  const now = Date.now()
  const { insights, results } = report.insights
  // Every pattern of lows is printed, also when it was hidden on screen, and however many there are.
  const isKept = (i: Insight): boolean =>
    i.category === 'urgent' || i.category === 'low' || !isDismissed(i, dismissals, now)
  const chosen = insights.filter((i) => (withContext || !revealsContext(i)) && isKept(i))
  const shown = chosen.filter((i, index) => index < DEFAULT_CONFIG.maxShown || i.category === 'low')
  const notes = [
    [insights.length - chosen.length, 'left out by the user'],
    [chosen.length - shown.length, 'less important and not shown'],
  ] as const
  const unchecked = openChecks(results, !withContext)
  return (
    <Section title="Patterns to discuss">
      {insights.length === 0 && <p>{nothingFoundText(results)}</p>}
      {shown.map((insight) => <PrintedInsight key={insight.key} insight={insight} hidesContext={!withContext} f={f} />)}
      <p className="small muted">
        {notes.map(([count, why]) => count > 0 && `${plural(count, 'pattern')} ${why}. `)}
        {report.ignoredLows > 0 && `${plural(report.ignoredLows, 'low')} left out of the patterns by the user. `}
      </p>
      {unchecked.length > 0 && (
        <p className="small muted"><strong>Not checked, or only in part.</strong> {unchecked.join('. ')}.</p>
      )}
    </Section>
  )
}

interface PrintedInsightProps {
  readonly insight: Insight
  readonly hidesContext: boolean
  readonly f: Formatter
}

function PrintedInsight({ insight, hidesContext, f }: PrintedInsightProps) {
  const { title, finding } = insightText(insight, f, hidesContext)
  const caveats = caveatsFor(insight, hidesContext)
  return (
    <div className="insight">
      <h3>{title}</h3>
      <p>{finding}</p>
      {insight.safetyNotes.map((id) => <p key={id}><strong>{safetyText(id, f)}</strong></p>)}
      <p className="small muted">
        To review: {insight.topics.map((t) => TOPICS[t]).join(', ')}. Confidence: {CONFIDENCE[insight.confidence].toLowerCase()}.
        {caveats.length > 0 && ` ${caveats.map((c) => CAVEATS[c]).join(' ')}`}
      </p>
    </div>
  )
}
