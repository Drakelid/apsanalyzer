import { useState } from 'react'
import type { ComparedKey, Comparison } from '../../analysis/reports'
import type { DayNumber, Period } from '../../analysis/types'
import { AgpChart } from '../charts/AgpChart'
import { PeriodFields } from '../components/period'
import { LoadFailed, Loading, Notice, Screen, Section } from '../components/ui'
import { useAnalysis } from '../state/analysis'
import { PREGNANCY_MODE } from '../state/config'
import { useFormatter } from '../state/database'
import { todayHere } from '../state/today'
import { formatDay, formatPercent, formatPeriod, plural, signed, type Formatter } from '../text/format'

const SPLIT_DAYS = 14

export function Compare() {
  // The long report supplies the profile changes to choose from.
  const state = useAnalysis({ kind: 'report', period: 90 })
  const today = todayHere()
  const changes = state.status === 'ready' ? state.data.report.profileChanges : []
  return (
    <Screen title="Compare" intro="Two periods side by side, for example before and after a change.">
      <CompareForm today={today} changes={changes.filter((c) => c.day < today - 2)} />
    </Screen>
  )
}

interface CompareFormProps {
  readonly today: DayNumber
  readonly changes: readonly { readonly day: DayNumber; readonly name: string }[]
}

function CompareForm({ today, changes }: CompareFormProps) {
  const f = useFormatter()
  const [before, setBefore] = useState<Period>({ startDay: today - 28, endDay: today - 15 })
  const [after, setAfter] = useState<Period>({ startDay: today - 14, endDay: today - 1 })
  const splitAt = (day: DayNumber): void => {
    setBefore({ startDay: day - SPLIT_DAYS, endDay: day - 1 })
    setAfter({ startDay: day + 1, endDay: Math.min(day + SPLIT_DAYS, today - 1) })
  }
  const overlaps = before.startDay <= after.endDay && after.startDay <= before.endDay
  return (
    <>
      {changes.length > 0 && (
        <Section title="Around a profile change">
          <div className="row">
            {[...new Set(changes.map((c) => c.day))].reverse().map((day) => (
              <button key={day} type="button" onClick={() => splitAt(day)}>{formatDay(day)}</button>
            ))}
          </div>
        </Section>
      )}
      <div className="split even">
        <Section title="First period"><PeriodFields period={before} onChange={setBefore} /></Section>
        <Section title="Second period"><PeriodFields period={after} onChange={setAfter} /></Section>
      </div>
      {overlaps
        ? <Notice kind="note"><p>The two periods share some days. Choose periods that do not overlap.</p></Notice>
        : <CompareResult before={before} after={after} f={f} />}
    </>
  )
}

interface CompareResultProps {
  readonly before: Period
  readonly after: Period
  readonly f: Formatter
}

function CompareResult({ before, after, f }: CompareResultProps) {
  const state = useAnalysis({ kind: 'compare', before, after })
  if (state.status === 'loading') return <Loading />
  if (state.status === 'failed') return <LoadFailed />
  const { comparison } = state.data
  if (comparison.kind === 'differentTargets') {
    return <Notice kind="note"><p>Your targets changed between or within these periods{PREGNANCY_MODE && ', for example when pregnancy began'}, so their percentages cannot be compared.</p></Notice>
  }
  if (comparison.kind === 'notEnoughData') {
    return <Notice kind="note"><p>Each period needs at least 3 days with 70% sensor coverage.</p></Notice>
  }
  return <ComparisonView comparison={comparison} before={before} after={after} f={f} />
}

interface ComparisonViewProps extends CompareResultProps {
  readonly comparison: Extract<Comparison, { kind: 'ok' }>
}

function ComparisonView({ comparison, before, after, f }: ComparisonViewProps) {
  const percent = (v: number): string => `${v.toFixed(1)}%`
  const points = (v: number): string => `${signed(v, 1)} points`
  const rows: Readonly<Record<ComparedKey, { name: string; show: (v: number) => string; change: (v: number) => string }>> = {
    inRange: { name: 'In range', show: percent, change: points },
    below: { name: 'Below range', show: percent, change: points },
    above: { name: 'Above range', show: percent, change: points },
    mean: { name: 'Mean glucose', show: f.glucose, change: f.change },
    cv: { name: 'Variation (CV)', show: percent, change: points },
  }
  const parts = [comparison.before, comparison.after]
  const isTypical = [comparison.agpBefore, comparison.agpAfter].every((agp) => agp.status === 'full')
  return (
    <>
      {comparison.pregnancyWarning && (
        <Notice kind="note"><p>Pregnancy changes insulin needs from week to week. It may explain a difference between these periods.</p></Notice>
      )}
      <Section title="Result">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Figure</th>
                <th scope="col" className="number">{formatPeriod(before)}</th>
                <th scope="col" className="number">{formatPeriod(after)}</th>
                <th scope="col">Difference</th>
              </tr>
            </thead>
            <tbody>
              {comparison.metrics.map((m) => (
                <tr key={m.key}>
                  <th scope="row">{rows[m.key].name}</th>
                  <td className="number">{rows[m.key].show(m.before)}</td>
                  <td className="number">{rows[m.key].show(m.after)}</td>
                  <td>{rows[m.key].change(m.difference)}<br /><span className="muted">{m.isClear ? 'Clear difference' : 'No clear difference'}</span></td>
                </tr>
              ))}
              <tr>
                <th scope="row">Sensor coverage</th>
                {parts.map((m, i) => <td key={i} className="number">{formatPercent(m.coverage * 100)}<br /><span className="muted">{plural(m.days, 'day')}</span></td>)}
                <td />
              </tr>
            </tbody>
          </table>
        </div>
        <p className="small muted">“No clear difference” means that ordinary variation between days could explain it.</p>
        {parts.some((m) => !m.reliable) && (
          <Notice kind="note"><p>Less certain, because a period has fewer than 14 days or less than 70% sensor coverage.</p></Notice>
        )}
      </Section>
      <Section title="Typical days">
        {!isTypical && <p className="small muted">14 days or more in each period give a dependable picture.</p>}
        {comparison.agpBefore.status === 'tooLittle' || comparison.agpAfter.status === 'tooLittle'
          ? <p>Each period needs at least 5 days for a typical day.</p>
          : <AgpChart agp={comparison.agpBefore} second={comparison.agpAfter} targets={comparison.after.targets} f={f} />}
      </Section>
    </>
  )
}
