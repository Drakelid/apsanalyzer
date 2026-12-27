import type { InsightReport } from '../../analysis/engine'
import type { Insight } from '../../analysis/types'
import { pathTo } from '../state/router'
import type { Formatter } from '../text/format'
import { CATEGORIES, DATA_TYPES, insightText, missingTypes, outcomeText, RULE_NAMES } from '../text/insights'

export const CONFIDENCE = { high: 'High', medium: 'Medium' } as const

interface InsightCardProps {
  readonly insight: Insight
  readonly f: Formatter
}

export function InsightCard({ insight, f }: InsightCardProps) {
  const { title, finding } = insightText(insight, f)
  return (
    <a className="insight" href={pathTo('insight', insight.key)}>
      <span className={`kind ${insight.category}`}>{CATEGORIES[insight.category]}</span>
      <h3>{title}</h3>
      <p>{finding}</p>
      <p className="small muted">Confidence: {CONFIDENCE[insight.confidence]}</p>
    </a>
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
