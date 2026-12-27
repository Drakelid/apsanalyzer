import type { InsightReport } from '../../analysis/engine'
import type { AnalysisReport } from '../../analysis/reports'
import { VERY_LOW } from '../../analysis/targets'
import type { Insight } from '../../analysis/types'
import { pathTo } from '../state/router'
import type { Formatter } from '../text/format'
import { CATEGORIES, DATA_TYPES, insightText, missingTypes, outcomeText, RULE_NAMES, safetyText } from '../text/insights'
import { Notice } from './ui'

export const CONFIDENCE = { high: 'High', medium: 'Medium' } as const

interface InsightCardProps {
  readonly insight: Insight
  readonly f: Formatter
}

export function InsightCard({ insight, f }: InsightCardProps) {
  const { title, finding } = insightText(insight, f)
  return (
    <a className="insight opens" href={pathTo('insight', insight.key)}>
      <div className="insight-head">
        <span className={`kind ${insight.category}`}>{CATEGORIES[insight.category]}</span>
        <span className="small muted">Confidence: {CONFIDENCE[insight.confidence].toLowerCase()}</span>
      </div>
      <h3>{title}</h3>
      <p>{finding}</p>
      {insight.safetyNotes.map((id) => <p key={id}><strong>{safetyText(id, f)}</strong></p>)}
    </a>
  )
}

const VERY_LOW_LIMIT = 1

interface VeryLowNoticeProps {
  readonly report: AnalysisReport
  readonly f: Formatter
}

/** Shown on screen and in the PDF. */
export function VeryLowNotice({ report: { veryLow }, f }: VeryLowNoticeProps) {
  if (veryLow === null || veryLow.percent <= VERY_LOW_LIMIT) return null
  return (
    <Notice kind="alert">
      <p>
        {veryLow.percent.toFixed(1)}% of the time{veryLow.isLatest && ' in the last 14 days of the period'} was
        below {f.glucose(VERY_LOW)}. The recommended limit is {VERY_LOW_LIMIT}%. Contact your care team about it.
      </p>
    </Notice>
  )
}

/** Lists every check, so that a missing insight is never mistaken for good news. */
export function CheckList({ report }: { readonly report: InsightReport }) {
  const shown = report.results.filter((r) => !(r.ruleId === 'N1' && r.outcome.kind === 'noPattern'))
  const missing = shown.filter((r) => r.outcome.kind === 'notEnoughData').length
  const types = missingTypes(shown)
  return (
    <>
      {types.length > 0 && (
        <p className="small muted">
          Some checks could not be made. Missing or incomplete: {types.map((type) => DATA_TYPES[type]).join(', ')}.{' '}
          <a href={pathTo('connections')}>See Connections</a>
        </p>
      )}
      <details>
        <summary>
          What was checked{missing > 0 && ` (${missing} could not be checked)`}
        </summary>
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Check</th><th scope="col">Result</th></tr></thead>
            <tbody>
              {shown.map(({ ruleId, outcome }) => (
                <tr key={ruleId}><th scope="row">{RULE_NAMES[ruleId]}</th><td>{outcomeText(outcome)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  )
}
