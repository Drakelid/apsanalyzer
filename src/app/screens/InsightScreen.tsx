import type { AnalysisReport } from '../../analysis/reports'
import { createClock, dayToIso } from '../../analysis/time'
import { partsOfDay } from '../../analysis/engine'
import type { Evidence, Insight } from '../../analysis/types'
import { AgpChart } from '../charts/AgpChart'
import { DayTile } from '../charts/DayTiles'
import { CONFIDENCE } from '../components/insights'
import { usePeriod } from '../components/period'
import { StoppedNotice } from '../components/StoppedNotice'
import { LoadFailed, Loading, Notice, Screen, Section } from '../components/ui'
import { useAnalysis } from '../state/analysis'
import { db, dismissalOf, isDismissed, useDismissals, useFormatter } from '../state/database'
import { navigate, pathTo } from '../state/router'
import { formatClock, formatDay, formatDuration, formatPercent, type Formatter } from '../text/format'
import { CATEGORIES, CAVEATS, factorText, insightText, outcomeText, RULE_NAMES, safetyText, TOPICS } from '../text/insights'

interface InsightScreenProps {
  readonly insightKey: string
}

export function InsightScreen({ insightKey }: InsightScreenProps) {
  const { period } = usePeriod()
  const state = useAnalysis({ kind: 'report', period })
  const f = useFormatter()
  const reply = state.status === 'ready' ? state.data : null
  const insight = reply?.report.insights.insights.find((i) => i.key === insightKey)
  const kind = insight && <span className={`kind ${insight.category}`}>{CATEGORIES[insight.category]}</span>
  const title = insight !== undefined ? insightText(insight, f).title : reply === null ? 'Insight' : 'No longer found'
  return (
    <Screen title={title} intro={kind}>
      {state.status === 'loading' && <Loading />}
      {state.status === 'failed' && <LoadFailed />}
      {reply !== null && <StoppedNotice reply={reply} endDay={reply.report.period.endDay} />}
      {reply !== null && (insight === undefined
        ? <NotFound insightKey={insightKey} report={reply.report} />
        : <InsightDetail insight={insight} report={reply.report} minuteOf={createClock(reply.offsets).minuteOf} f={f} />)}
    </Screen>
  )
}

interface NotFoundProps {
  readonly insightKey: string
  readonly report: AnalysisReport
}

/** A pattern can be gone, or the check could not be made. The two must not look the same. */
function NotFound({ insightKey, report }: NotFoundProps) {
  const result = report.insights.results.find((r) => r.ruleId === insightKey.split('-')[0])
  const kind = result?.outcome.kind
  return (
    <>
      <p>
        {kind === 'found'
          ? 'This entry has changed. The overview shows what was found now.'
          : kind === 'noPattern'
            ? 'This pattern was not found in the period you have chosen.'
            : 'It is not known whether this pattern is present in the period you have chosen.'}
      </p>
      {result !== undefined && result.outcome.kind !== 'found' && (
        <p>{RULE_NAMES[result.ruleId]}: {outcomeText(result.outcome)}.</p>
      )}
      <p><a href="#/">Back to the overview</a></p>
    </>
  )
}

interface InsightDetailProps {
  readonly insight: Insight
  readonly report: AnalysisReport
  readonly minuteOf: (time: number) => number
  readonly f: Formatter
}

function InsightDetail({ insight, report, minuteOf, f }: InsightDetailProps) {
  const { finding } = insightText(insight, f)
  const agp = report.agp[report.agp.length - 1]
  const parts = partsOfDay(insight)
  const days = new Set(insight.evidence.map((e) => e.day))
  const tiles = report.days.filter((d) => days.has(d.day)).slice(-14)
  return (
    <>
      <p>{finding}</p>
      {insight.safetyNotes.map((id) => <Notice key={id} kind="alert"><p>{safetyText(id, f)}</p></Notice>)}
      {agp !== undefined && parts.length > 0 && agp.agp.status !== 'tooLittle' && (
        <Section title="At this time of day">
          <AgpChart agp={agp.agp} targets={agp.targets} f={f} highlight={parts.map((p) => [p.from, p.to] as const)} />
        </Section>
      )}
      {insight.ruleId === 'M1' && insight.params.alreadyLonger !== true && (
        <Section title="Follow meals for longer?">
          <p>
            If your food is often absorbed slowly, the app can follow each meal for longer and turn off the
            checks that assume normal absorption. Nothing changes until you choose it.
          </p>
          <p><a className="button" href={pathTo('context')}>Choose in Health context</a></p>
        </Section>
      )}
      {insight.factors.length > 0 && (
        <Section title="What was happening">
          <ul>{insight.factors.map((factor) => <li key={factor.id}>{factorText(factor)}</li>)}</ul>
          <p className="small muted">These things happened at the same time. That does not prove that they were the cause.</p>
        </Section>
      )}
      <Section title="Worth reviewing with your care team">
        <ul>{insight.topics.map((topic) => <li key={topic}>{TOPICS[topic]}</li>)}</ul>
      </Section>
      <Section title="How certain is this?">
        <p>
          Confidence: <strong>{CONFIDENCE[insight.confidence]}</strong>. The sensor covered{' '}
          {formatPercent(insight.coverage * 100)} of the time.
        </p>
        {insight.caveats.length > 0 && <ul>{insight.caveats.map((c) => <li key={c}>{CAVEATS[c]}</li>)}</ul>}
      </Section>
      {tiles.length > 0 && (
        <Section title="The days behind it">
          <div className="day-grid">
            {tiles.map((day) => <DayTile key={day.day} day={day} targets={report.parts[report.parts.length - 1]!.targets} />)}
          </div>
        </Section>
      )}
      <Section title="Every occurrence">
        <EvidenceList evidence={insight.evidence} minuteOf={minuteOf} />
      </Section>
      <DismissButtons insight={insight} />
    </>
  )
}

interface EvidenceListProps {
  readonly evidence: readonly Evidence[]
  readonly minuteOf: (time: number) => number
}

const LONG_MIN = 20 * 60

function EvidenceList({ evidence, minuteOf }: EvidenceListProps) {
  if (evidence.length === 0) return <p className="muted">There are no single events to show for this one.</p>
  return (
    <ul className="items">
      {[...evidence].reverse().map((e) => {
        const minutes = (e.end - e.start) / 60_000
        return (
          <li key={`${e.start}-${e.end}`}>
            <a className="item-link" href={pathTo('day', dayToIso(e.day))}>
              <span>{formatDay(e.day)}</span>
              <span className="muted">
                {minutes >= LONG_MIN ? 'whole day' : `${formatClock(minuteOf(e.start))}, ${formatDuration(minutes)}`}
              </span>
            </a>
          </li>
        )
      })}
    </ul>
  )
}

function DismissButtons({ insight }: { readonly insight: Insight }) {
  const dismissals = useDismissals()
  // Falling insulin needs in pregnancy can be acknowledged, but not hidden.
  if (insight.category === 'urgent') return null
  const dismiss = async (notUseful: boolean): Promise<void> => {
    await db.dismissals.put(dismissalOf(insight, notUseful, Date.now()))
    navigate('')
  }
  if (isDismissed(insight, dismissals ?? [], Date.now())) {
    return (
      <Notice>
        <p>You have hidden this insight for 14 days.</p>
        <div><button type="button" onClick={() => void db.dismissals.delete(insight.key)}>Show it again</button></div>
      </Notice>
    )
  }
  return (
    <div className="row">
      <button type="button" onClick={() => void dismiss(false)}>Hide for 14 days</button>
      <button type="button" onClick={() => void dismiss(true)}>Not useful</button>
    </div>
  )
}
