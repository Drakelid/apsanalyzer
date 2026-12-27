import { MIN_COVERAGE, RELIABLE_DAYS, type Metrics } from '../../analysis/metrics'
import { formatPercent, plural, signed, type Formatter } from '../text/format'
import { Notice } from './ui'

interface StatListProps {
  readonly metrics: Metrics
  readonly previous: Metrics | null
  readonly f: Formatter
}

export function StatList({ metrics: m, previous, f }: StatListProps) {
  const change = (key: 'below' | 'above' | 'cv'): string | null =>
    previous === null ? null : `${signed(m[key] - previous[key], 1)} points from the period before`
  const items: readonly { readonly name: string; readonly value: string; readonly note: string | null }[] = [
    { name: 'Mean glucose', value: f.glucose(m.mean), note: previous === null ? null : `${f.change(m.mean - previous.mean)} from the period before` },
    { name: 'Below range', value: formatPercent(m.below), note: change('below') },
    { name: 'Above range', value: formatPercent(m.above), note: change('above') },
    { name: 'Variation (CV)', value: `${m.cv.toFixed(0)}%`, note: '36% or less is considered stable' },
    { name: 'Standard deviation', value: f.glucose(m.sd), note: null },
    ...(m.gmi === null ? [] : [{ name: 'GMI', value: `${m.gmi.toFixed(1)}%`, note: 'Estimated from glucose, not a lab HbA1c' }]),
    ...(m.gri === null ? [] : [{ name: 'Glycemia Risk Index', value: m.gri.toFixed(0), note: 'From 0 to 100, lower is better' }]),
    { name: 'Tight range', value: formatPercent(m.tight), note: `${f.value(70)}–${f.glucose(140)}` },
    { name: 'Sensor coverage', value: formatPercent(m.coverage * 100), note: plural(m.days, 'day') },
  ]
  return (
    <dl className="stats">
      {items.map((i) => (
        <div key={i.name}>
          <dt>{i.name}</dt>
          <dd>{i.value}{i.note !== null && <span className="note">{i.note}</span>}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Shown whenever figures rest on too little data. */
export function DataQuality({ metrics }: { readonly metrics: Metrics }) {
  if (metrics.reliable) return null
  const reasons = [
    metrics.coverage < MIN_COVERAGE ? `the sensor covered only ${formatPercent(metrics.coverage * 100)} of the time` : null,
    metrics.days < RELIABLE_DAYS ? `there are only ${plural(metrics.days, 'day')} of data` : null,
  ].filter((r) => r !== null)
  return (
    <Notice kind="note">
      <p>These figures are less certain, because {reasons.join(' and ')}. At least 14 days with 70% coverage are recommended.</p>
    </Notice>
  )
}
