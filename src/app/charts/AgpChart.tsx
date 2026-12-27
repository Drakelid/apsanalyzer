import { useState } from 'react'
import { SLOT_MIN, smoothCurve, type Agp, type AgpSlot } from '../../analysis/agp'
import type { TargetProfile } from '../../analysis/types'
import { formatClock, type Formatter } from '../text/format'
import { areaPath, DAY_TICKS, linePath, Plot, type Point, type RangePoint } from './Plot'
import { ChartTable } from './ChartTable'
import { glucoseAxis } from './glucoseAxis'

type CurveId = 'p5' | 'p25' | 'p50' | 'p75' | 'p95'

const middle = (index: number): number => index * SLOT_MIN + SLOT_MIN / 2

function curve(agp: Agp, id: CurveId): readonly Point[] {
  return smoothCurve(agp.slots, id).map((y, i) => ({ x: middle(i), y }))
}

function between(agp: Agp, low: CurveId, high: CurveId): readonly RangePoint[] {
  const upper = curve(agp, high)
  return curve(agp, low).map((p, i) => ({ x: p.x, low: p.y, high: upper[i]!.y }))
}

export function agpSummary(agp: Agp, f: Formatter, start = 'On a typical day'): string {
  const slots = agp.slots.filter((s): s is AgpSlot & { p50: number } => s.p50 !== null)
  if (slots.length === 0) return 'There is too little data to draw a typical day.'
  const highest = slots.reduce((a, b) => (b.p50 > a.p50 ? b : a))
  const lowest = slots.reduce((a, b) => (b.p50 < a.p50 ? b : a))
  return (
    `${start}, glucose is highest around ${formatClock(highest.startMin)} (${f.glucose(highest.p50)}) ` +
    `and lowest around ${formatClock(lowest.startMin)} (${f.glucose(lowest.p50)}).`
  )
}

interface AgpChartProps {
  readonly agp: Agp
  readonly targets: TargetProfile
  readonly f: Formatter
  /** A second period drawn on top, for comparison. */
  readonly second?: Agp
  /** Times of day to point out, in minutes. */
  readonly highlight?: readonly (readonly [number, number])[]
  /** Leaves out the table, where the full report is one step away. */
  readonly isBrief?: boolean
}

export function AgpChart({ agp, targets, f, second, highlight = [], isBrief = false }: AgpChartProps) {
  const [minute, setMinute] = useState<number | null>(null)
  const all = [...agp.slots, ...(second?.slots ?? [])]
  const highest = Math.max(targets.upper, ...all.map((s) => s.p95 ?? s.p75 ?? 0))
  const axis = glucoseAxis(targets, highest, f)
  const slot = minute === null ? undefined : agp.slots[Math.min(95, Math.floor(minute / SLOT_MIN))]
  const other = slot === undefined ? undefined : second?.slots[agp.slots.indexOf(slot)]
  const isCompared = second !== undefined
  const summary = isCompared
    ? `${agpSummary(agp, f, 'In the first period')} ${agpSummary(second, f, 'In the second period')}`
    : agpSummary(agp, f)
  return (
    <figure className="chart">
      <p className="readout">
        {slot === undefined ? (
          <span className="muted">Touch the chart to see values.</span>
        ) : (
          <SlotText slot={slot} other={other} f={f} />
        )}
      </p>
      <Plot
        label={`Typical day. ${summary}`}
        height={260}
        xRange={[0, 1440]}
        yRange={axis.range}
        xTicks={DAY_TICKS}
        yTicks={axis.ticks}
        target={axis.target}
        cursor={minute}
        onPoint={setMinute}
      >
        {(scale) => (
          <>
            {highlight.map(([from, to]) => (
              <rect
                key={from}
                className="highlight"
                x={scale.x(from)}
                width={scale.x(to) - scale.x(from)}
                y={scale.top}
                height={scale.bottom - scale.top}
              />
            ))}
            {!isCompared && <path className="outer" d={areaPath(between(agp, 'p5', 'p95'), scale)} />}
            <path className="inner" d={areaPath(between(agp, 'p25', 'p75'), scale)} />
            {second && <path className="inner second" d={areaPath(between(second, 'p25', 'p75'), scale)} />}
            <path className="median" d={linePath(curve(agp, 'p50'), scale)} />
            {second && <path className="median second" d={linePath(curve(second, 'p50'), scale)} />}
          </>
        )}
      </Plot>
      <ul className="legend">
        <li><span className="swatch line bg-median" />{isCompared ? 'First period, median' : 'Median'}</li>
        {isCompared && <li><span className="swatch line bg-series-2" />Second period, median (dashed)</li>}
        <li><span className="swatch bg-inner" />{isCompared ? 'First period, half of the days' : 'Half of the days (25–75%)'}</li>
        {isCompared && <li><span className="swatch bg-inner-second" />Second period, half of the days</li>}
        {!isCompared && agp.slots.some((s) => s.p5 !== null) && (
          <li><span className="swatch bg-outer" />Most days (5–95%)</li>
        )}
        <li><span className="swatch bg-target" />Target range</li>
      </ul>
      <figcaption>{summary}</figcaption>
      {!isBrief && <AgpTable agp={agp} second={second} f={f} />}
    </figure>
  )
}

interface SlotTextProps {
  readonly slot: AgpSlot
  readonly other: AgpSlot | undefined
  readonly f: Formatter
}

function SlotText({ slot, other, f }: SlotTextProps) {
  const time = formatClock(slot.startMin)
  if (slot.p50 === null) return <>{time}: too little data</>
  return (
    <>
      <strong>{time}</strong> median {f.glucose(slot.p50)}
      {other?.p50 != null && <> in the first period, {f.glucose(other.p50)} in the second</>}
      {slot.p25 !== null && slot.p75 !== null && other === undefined && (
        <>, half of days {f.value(slot.p25)}–{f.value(slot.p75)}</>
      )}
      {slot.p5 !== null && slot.p95 !== null && other === undefined && (
        <>, most days {f.value(slot.p5)}–{f.value(slot.p95)}</>
      )}
    </>
  )
}

interface AgpTableProps {
  readonly agp: Agp
  readonly second: Agp | undefined
  readonly f: Formatter
}

const PERCENTILES = [
  { id: 'p5', name: '5%' }, { id: 'p25', name: '25%' }, { id: 'p50', name: 'Median' }, { id: 'p75', name: '75%' }, { id: 'p95', name: '95%' },
] as const
const COMPARED = [
  { id: 'p25', name: '25%' }, { id: 'p50', name: 'median' }, { id: 'p75', name: '75%' },
] as const

function AgpTable({ agp, second, f }: AgpTableProps) {
  const show = (value: number | null | undefined): string => (value == null ? '–' : f.value(value))
  const hourly = agp.slots.flatMap((slot, i) => (i % 4 === 0 ? [{ slot, other: second?.slots[i] }] : []))
  const columns = second === undefined
    ? PERCENTILES.map((p) => p.name)
    : ['First', 'Second'].flatMap((period) => COMPARED.map((p) => `${period} ${p.name}`))
  return (
    <ChartTable
      columns={['Time', ...columns]}
      rows={hourly.map(({ slot, other }) => ({
        name: formatClock(slot.startMin),
        cells: second === undefined
          ? PERCENTILES.map((p) => show(slot[p.id]))
          : [...COMPARED.map((p) => show(slot[p.id])), ...COMPARED.map((p) => show(other?.[p.id]))],
      }))}
    />
  )
}
