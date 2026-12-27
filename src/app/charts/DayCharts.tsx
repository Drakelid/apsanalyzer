import { useState } from 'react'
import { bandOf } from '../../analysis/metrics'
import type { DayDetail } from '../../analysis/reports'
import { lastIndexAtOrBefore } from '../../analysis/time'
import { mean } from '../../analysis/stats'
import { HOUR, MINUTE } from '../../analysis/types'
import { formatClock, formatUnits, type Formatter } from '../text/format'
import { ChartTable } from './ChartTable'
import { glucoseAxis, valueTicks } from './glucoseAxis'
import { linePath, Plot, type Point, type Scale, type Tick } from './Plot'

interface DayChartsProps {
  readonly detail: DayDetail
  readonly minuteOf: (time: number) => number
  readonly f: Formatter
}

const MAX_GAP_MS = 20 * MINUTE

/** Adds a break where nothing was recorded for a while. */
function withGaps(points: readonly { readonly time: number; readonly y: number | null }[]): readonly Point[] {
  return points.flatMap((p, i) => {
    const previous = points[i - 1]
    const point = { x: p.time, y: p.y }
    return previous !== undefined && p.time - previous.time > MAX_GAP_MS
      ? [{ x: previous.time, y: null }, point]
      : [point]
  })
}

function steps(detail: DayDetail, key: 'delivered' | 'scheduled'): readonly Point[] {
  return detail.basal.flatMap((b, i) => {
    const previous = detail.basal[i - 1]
    const gap = previous !== undefined && previous.end < b.start ? [{ x: b.start, y: null }] : []
    return [...gap, { x: b.start, y: b[key] }, { x: b.end, y: b[key] }]
  })
}

function basalSummary({ basal, insulin }: DayDetail): string {
  const total = (key: 'delivered' | 'scheduled'): string =>
    formatUnits(basal.reduce((sum, b) => sum + (b[key] * (b.end - b.start)) / HOUR, 0))
  const isIncomplete = insulin !== null && !insulin.complete
  return (
    `${total('delivered')} of basal was delivered and ${total('scheduled')} was scheduled.` +
    (isIncomplete ? ' The day is not complete. Where nothing was recorded, the scheduled rate is assumed.' : '')
  )
}

function highestStatus(
  { status }: DayDetail,
  key: 'iob' | 'cob',
  show: (value: number) => string,
  minuteOf: (time: number) => number,
): string {
  const known = status.flatMap((s) => (s[key] === null ? [] : [{ time: s.time, value: s[key] }]))
  if (known.length === 0) return 'The loop did not report this.'
  const highest = known.reduce((a, b) => (b.value > a.value ? b : a))
  return highest.value <= 0
    ? 'Never above zero.'
    : `Highest ${show(highest.value)} at ${formatClock(minuteOf(highest.time))}.`
}

/** Glucose, basal, IOB and COB on one time axis, each with its own scale. */
export function DayCharts({ detail, minuteOf, f }: DayChartsProps) {
  const [time, setTime] = useState<number | null>(null)
  const { start, end, samples, targets, status, boluses, carbs, basal } = detail
  const xTicks: readonly Tick[] = [0, 6, 12, 18].map((hour) => ({
    value: start + hour * 60 * MINUTE,
    label: formatClock(minuteOf(start + hour * 60 * MINUTE)),
  })).concat({ value: end, label: '24:00' })
  const common = { xRange: [start, end] as const, xTicks, cursor: time, onPoint: setTime }

  const highest = Math.max(0, ...samples.map((s) => s.mgdl))
  const axis = glucoseAxis(targets, highest, f)
  const basalTicks = valueTicks(Math.max(0, ...basal.flatMap((b) => [b.delivered, b.scheduled])), 2)
  const iobTicks = valueTicks(Math.max(0, ...status.map((s) => s.iob ?? 0)), 2)
  const cobTicks = valueTicks(Math.max(0, ...status.map((s) => s.cob ?? 0)), 2)
  const top = (ticks: readonly Tick[]): number => ticks[ticks.length - 1]!.value
  const manual = boluses.filter((b) => b.type === 'manual')
  const smbs = boluses.filter((b) => b.type === 'smb')

  return (
    <figure className="chart">
      <p className="readout">
        {time === null
          ? <span className="muted">Touch the chart to see values.</span>
          : <Readout detail={detail} time={time} minuteOf={minuteOf} f={f} />}
      </p>
      <Plot {...common} label="Glucose through the day" height={240} yRange={axis.range} yTicks={axis.ticks} target={axis.target}>
        {(scale) => (
          <>
            {samples.map((s) => (
              <circle key={s.time} className={`dot-${bandOf(s.mgdl, targets)}`} cx={scale.x(s.time)} cy={scale.y(s.mgdl)} r={2} />
            ))}
            {carbs.map((c, i) => <CarbMark key={i} scale={scale} time={c.time} grams={c.grams} />)}
            {manual.map((b, i) => <BolusMark key={i} scale={scale} time={b.time} units={b.units} />)}
          </>
        )}
      </Plot>
      {basal.length === 0 && samples.length > 0 && (
        <p className="small muted">There are no insulin records for this day, so basal is not known.</p>
      )}
      {basal.length > 0 && (
        <>
          <h3>Basal, units per hour</h3>
          <p className="small muted">{basalSummary(detail)}</p>
          <Plot {...common} label="Delivered and scheduled basal through the day" height={110} yRange={[0, top(basalTicks)]} yTicks={basalTicks}>
            {(scale) => (
              <>
                <path className="trace" d={linePath(steps(detail, 'delivered'), scale)} />
                <path className="trace dashed" d={linePath(steps(detail, 'scheduled'), scale)} />
                {smbs.map((b, i) => (
                  <rect key={i} className="fill-ink" x={scale.x(b.time) - 1} width={2} y={scale.bottom - 10} height={10} />
                ))}
              </>
            )}
          </Plot>
        </>
      )}
      {status.length > 0 && (
        <>
          <h3>Insulin on board, units</h3>
          <p className="small muted">{highestStatus(detail, 'iob', formatUnits, minuteOf)}</p>
          <Plot {...common} label="Insulin on board through the day" height={90} yRange={[0, top(iobTicks)]} yTicks={iobTicks}>
            {(scale) => (
              <path className="trace" d={linePath(withGaps(status.map((s) => ({ time: s.time, y: s.iob }))), scale)} />
            )}
          </Plot>
          <h3>Carbs on board as reported by the loop, grams</h3>
          <p className="small muted">{highestStatus(detail, 'cob', (v) => `${Math.round(v)} g`, minuteOf)}</p>
          <Plot {...common} label="Carbs on board through the day" height={90} yRange={[0, top(cobTicks)]} yTicks={cobTicks}>
            {(scale) => (
              <path className="trace second" d={linePath(withGaps(status.map((s) => ({ time: s.time, y: s.cob }))), scale)} />
            )}
          </Plot>
        </>
      )}
      <ul className="legend">
        {carbs.length > 0 && <li><span className="swatch bg-series-2" />Carbs (g)</li>}
        {manual.length > 0 && <li><span className="swatch bg-series-1" />Bolus (U)</li>}
        {basal.length > 0 && <li><span className="swatch line bg-series-1" />Delivered basal</li>}
        {basal.length > 0 && <li><span className="swatch line bg-muted" />Scheduled basal (dashed)</li>}
        {smbs.length > 0 && <li><span className="swatch bg-ink" />SMB, short marks below the basal</li>}
      </ul>
      {samples.length > 0 && (
        <figcaption>
          Glucose was between {f.value(Math.min(...samples.map((s) => s.mgdl)))} and {f.glucose(highest)}.
        </figcaption>
      )}
      <ChartTable columns={['Hour', 'Glucose', 'Basal, U/h', 'IOB, U', 'COB, g']} rows={hourRows(detail, minuteOf, f)} />
    </figure>
  )
}

/** Hourly means. Basal is the rate at the start of the hour. */
function hourRows({ start, end, samples, basal, status }: DayDetail, minuteOf: (time: number) => number, f: Formatter) {
  const average = (values: readonly (number | null)[], show: (value: number) => string): string => {
    const known = values.filter((v) => v !== null)
    return known.length === 0 ? '–' : show(mean(known))
  }
  return Array.from({ length: Math.round((end - start) / HOUR) }, (_, i) => {
    const from = start + i * HOUR
    const during = <T extends { readonly time: number }>(items: readonly T[]): readonly T[] =>
      items.filter((item) => item.time >= from && item.time < from + HOUR)
    const loop = during(status)
    const rate = basal.find((b) => from >= b.start && from < b.end)
    return {
      // Numbered, because an hour occurs twice on the day that daylight saving time ends.
      key: i,
      name: formatClock(minuteOf(from)),
      cells: [
        average(during(samples).map((s) => s.mgdl), f.value),
        rate === undefined ? '–' : rate.delivered.toFixed(2),
        average(loop.map((s) => s.iob), (v) => v.toFixed(1)),
        average(loop.map((s) => s.cob), (v) => v.toFixed(0)),
      ],
    }
  })
}

interface CarbMarkProps {
  readonly scale: Scale
  readonly time: number
  readonly grams: number
}

function CarbMark({ scale, time, grams }: CarbMarkProps) {
  const x = scale.x(time)
  return (
    <g>
      <rect className="fill-2 mark" x={x - 5} y={scale.bottom - 13} width={10} height={10} />
      <text className="strong" x={x} y={scale.bottom - 17} textAnchor="middle">{Math.round(grams)}</text>
    </g>
  )
}

interface BolusMarkProps {
  readonly scale: Scale
  readonly time: number
  readonly units: number
}

function BolusMark({ scale, time, units }: BolusMarkProps) {
  const x = scale.x(time)
  return (
    <g>
      <path className="fill-1 mark" d={`M${x - 6} ${scale.top + 14}h12l-6 9Z`} />
      <text className="strong" x={x} y={scale.top + 10} textAnchor="middle">{units.toFixed(1)}</text>
    </g>
  )
}

interface ReadoutProps extends DayChartsProps {
  readonly time: number
}

function Readout({ detail, time, minuteOf, f }: ReadoutProps) {
  const near = <T extends { readonly time: number }>(items: readonly T[]): T | undefined => {
    const item = items[lastIndexAtOrBefore(items, time, (i) => i.time)]
    return item !== undefined && time - item.time <= MAX_GAP_MS ? item : undefined
  }
  const sample = near(detail.samples)
  const status = near(detail.status)
  const basal = detail.basal.find((b) => time >= b.start && time < b.end)
  return (
    <>
      <strong>{formatClock(minuteOf(time))}</strong>{' '}
      {[
        sample === undefined ? 'no glucose data' : f.glucose(sample.mgdl),
        status?.iob == null ? null : `IOB ${formatUnits(status.iob)}`,
        status?.cob == null ? null : `COB ${Math.round(status.cob)} g`,
        basal === undefined
          ? null
          : `basal ${basal.delivered.toFixed(2)} U/h (scheduled ${basal.scheduled.toFixed(2)})`,
      ].filter((part) => part !== null).join(', ')}
    </>
  )
}
