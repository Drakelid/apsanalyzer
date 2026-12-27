import { goalStatus, type Band, type Metrics } from '../../analysis/metrics'
import { formatDuration, formatShares, type Formatter } from '../text/format'

export const BAND_NAMES: Readonly<Record<Band['id'], string>> = {
  veryLow: 'Very low',
  low: 'Low',
  inRange: 'In range',
  high: 'High',
  veryHigh: 'Very high',
}

export function bandLimits(band: Band, f: Formatter): string {
  if (band.from === null) return `below ${f.value(band.to ?? 0)}`
  if (band.to === null) return `above ${f.value(band.from)}`
  return band.id === 'inRange'
    ? `${f.value(band.from)}–${f.value(band.to)}`
    : `${f.value(band.from)} to ${f.value(band.to)}`
}

interface ThinRangeBarProps {
  readonly metrics: Metrics
}

/** The bar alone. Its numbers are always given next to it. */
export function ThinRangeBar({ metrics }: ThinRangeBarProps) {
  return (
    <div className="range-bar thin" aria-hidden="true">
      {metrics.bands.filter((b) => b.percent > 0).map((b) => (
        <span key={b.id} className={`bg-${b.id}`} style={{ flexGrow: b.percent }} />
      ))}
    </div>
  )
}

interface RangeBarProps {
  readonly metrics: Metrics
  readonly f: Formatter
  /** Left out for a single day, which is often not complete. */
  readonly showsTime?: boolean
}

const GOAL_KEYS = [
  { key: 'inRange', name: 'In range', sign: 'above' },
  { key: 'below', name: 'All lows', sign: 'below' },
  { key: 'veryLow', name: 'Very low', sign: 'below' },
  { key: 'above', name: 'All highs', sign: 'below' },
  { key: 'veryHigh', name: 'Very high', sign: 'below' },
] as const

function Bar({ metrics }: ThinRangeBarProps) {
  return (
    <div className="range-bar" aria-hidden="true">
      {metrics.bands.filter((b) => b.percent > 0).map((b) => (
        <span key={b.id} className={`bg-${b.id}`} style={{ flexGrow: b.percent }} />
      ))}
    </div>
  )
}

/** The bar with only the shares outside the range, for places where the full table is further down. */
export function RangeSummary({ metrics }: ThinRangeBarProps) {
  const shares = formatShares(metrics.bands.map((b) => b.percent))
  const outside = metrics.bands.filter((b) => b.id !== 'inRange' && b.percent > 0)
  const goals = GOAL_KEYS.map(({ key }) => goalStatus(metrics, key)).filter((status) => status !== 'none')
  const met = goals.filter((status) => status === 'met').length
  return (
    <div className="stack">
      <Bar metrics={metrics} />
      <ul className="legend" aria-label="Outside the range">
        {outside.map((b) => (
          <li key={b.id}>
            <span className={`swatch bg-${b.id}`} />{BAND_NAMES[b.id]} {shares[metrics.bands.indexOf(b)]}
          </li>
        ))}
        {goals.length > 0 && <li className="muted">{met} of {goals.length} goals met</li>}
      </ul>
    </div>
  )
}

/** Time in range with percentages, time per day and goals. */
export function RangeBar(props: RangeBarProps) {
  return <div className="stack"><Bar metrics={props.metrics} /><RangeTable {...props} /></div>
}

export function RangeTable({ metrics, f, showsTime = true }: RangeBarProps) {
  const shares = formatShares(metrics.bands.map((b) => b.percent))
  const goals = GOAL_KEYS.filter(({ key }) => goalStatus(metrics, key) !== 'none')
  return (
    <div className="stack">
      <div className="table-wrap">
        <table>
          <caption className="visually-hidden">Time in each glucose range</caption>
          <thead>
            <tr>
              <th scope="col">Range ({f.unitLabel})</th>
              <th scope="col" className="number">Share</th>
              {showsTime && <th scope="col" className="number">Per day</th>}
            </tr>
          </thead>
          <tbody>
            {[...metrics.bands].reverse().map((b) => (
              <tr key={b.id}>
                <th scope="row">
                  <span className={`swatch bg-${b.id}`} /> {BAND_NAMES[b.id]}{' '}
                  <span className="muted">{bandLimits(b, f)}</span>
                </th>
                <td className="number">{shares[metrics.bands.indexOf(b)]}</td>
                {showsTime && <td className="number">{formatDuration((b.percent / 100) * 1440)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {goals.length === 0 ? (
        <p className="small muted">No percentage goals are set for this target profile.</p>
      ) : (
        <ul className="legend" aria-label="Goals">
          {goals.map(({ key, name, sign }) => {
            const isMet = goalStatus(metrics, key) === 'met'
            return (
              <li key={key}>
                <span aria-hidden="true">{isMet ? '✓' : '○'}</span>
                {name} {sign} {metrics.targets.goals[key]}%: {isMet ? 'met' : 'not met'}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
