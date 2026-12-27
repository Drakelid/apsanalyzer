import { MIN_COVERAGE, RELIABLE_DAYS, type Metrics } from '../../analysis/metrics'
import { formatPercent, plural, signed, signedPoints, type Formatter } from '../text/format'
import { Notice } from './ui'

interface RangeChangeProps {
  readonly metrics: Metrics
  readonly previous: Metrics | null
}

/** The change in time in range from the period of equal length before. */
export function RangeChange({ metrics, previous }: RangeChangeProps) {
  if (previous === null) return null
  return (
    <p className="muted">
      {signedPoints(metrics.inRange - previous.inRange)} in range from the period before
    </p>
  )
}

type FigureKey = 'mean' | 'below' | 'above' | 'cv' | 'sd' | 'gmi' | 'gri' | 'tight'

interface StatListProps {
  readonly metrics: Metrics
  readonly previous: Metrics | null
  readonly f: Formatter
}

export function StatList({ metrics: m, previous, f }: StatListProps) {
  const points = (difference: number): string => `${signed(difference, 1)} points`
  const change = (key: FigureKey, show: (difference: number) => string): readonly string[] => {
    const [now, before] = [m[key], previous?.[key] ?? null]
    return now === null || before === null ? [] : [`Change ${show(now - before)}`]
  }
  const items: readonly { readonly name: string; readonly value: string; readonly notes: readonly string[] }[] = [
    { name: 'Mean glucose', value: f.glucose(m.mean), notes: change('mean', f.change) },
    { name: 'Below range', value: formatPercent(m.below), notes: change('below', points) },
    { name: 'Above range', value: formatPercent(m.above), notes: change('above', points) },
    { name: 'Variation (CV)', value: `${m.cv.toFixed(0)}%`, notes: ['36% or less is considered stable', ...change('cv', points)] },
    { name: 'Standard deviation', value: f.glucose(m.sd), notes: change('sd', f.change) },
    ...(m.gmi === null ? [] : [{ name: 'GMI', value: `${m.gmi.toFixed(1)}%`, notes: ['Estimated from glucose, not a lab HbA1c', ...change('gmi', points)] }]),
    ...(m.gri === null ? [] : [{ name: 'Glycemia Risk Index', value: m.gri.toFixed(0), notes: ['From 0 to 100, lower is better', ...change('gri', points)] }]),
    { name: 'Tight range', value: formatPercent(m.tight), notes: [`${f.value(70)}–${f.glucose(140)}`, ...change('tight', points)] },
    { name: 'Sensor coverage', value: formatPercent(m.coverage * 100), notes: [plural(m.days, 'day')] },
  ]
  return (
    <>
      {previous !== null && <p className="small muted">Changes are from the period of the same length before.</p>}
      <dl className="stats">
        {items.map((i) => (
          <div key={i.name}>
            <dt>{i.name}</dt>
            <dd>{i.value}{i.notes.map((note) => <span key={note} className="note">{note}</span>)}</dd>
          </div>
        ))}
      </dl>
    </>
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
