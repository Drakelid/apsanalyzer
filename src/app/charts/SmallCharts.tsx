import { useState } from 'react'
import type { BasalHour } from '../../analysis/insulin'
import { bandOf, type BandId } from '../../analysis/metrics'
import { mean } from '../../analysis/stats'
import type { DayReport, MealReport, WeekReport } from '../../analysis/reports'
import type { DayNumber, TargetProfile } from '../../analysis/types'
import { formatClock, formatDay, formatDuration, formatPercent, formatPeriod, formatShortDay, type Formatter } from '../text/format'
import { pathTo } from '../state/router'
import { dayToIso } from '../../analysis/time'
import { ChartTable } from './ChartTable'
import { BAND_NAMES, ThinRangeBar } from './RangeBar'
import { glucoseAxis, valueTicks } from './glucoseAxis'
import { DAY_TICKS, linePath, Plot, type Point, type Tick } from './Plot'

const quarterPoints = (day: DayReport): readonly Point[] =>
  day.quarters.map((y, i) => ({ x: i * 15 + 7.5, y }))

export const dayPath = (day: DayNumber): string => pathTo('day', dayToIso(day))

interface DayTileProps {
  readonly day: DayReport
  readonly targets: TargetProfile
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const TILE = { width: 140, height: 56, top: 300 }

/** One day in the calendar of daily profiles. */
export function DayTile({ day, targets }: DayTileProps) {
  const y = (mgdl: number): number =>
    TILE.height - ((Math.min(TILE.top, Math.max(40, mgdl)) - 40) / (TILE.top - 40)) * TILE.height
  const limits = day.metrics?.targets ?? targets
  const inRange = day.metrics === null ? 'no data' : `${formatPercent(day.metrics.inRange)} in range`
  return (
    <a className="day-tile" href={dayPath(day.day)}>
      <span className="day-name">
        <span>{formatDay(day.day)}</span>
        <span>{day.metrics === null ? '–' : formatPercent(day.metrics.inRange)}</span>
      </span>
      <span className="chart">
        <svg viewBox={`0 0 ${TILE.width} ${TILE.height}`} role="img" aria-label={inRange}>
          <rect className="target" width={TILE.width} y={y(limits.upper)} height={y(limits.lower) - y(limits.upper)} />
          {day.quarters.map((value, i) =>
            value === null ? null : (
              <circle key={i} className={`dot-${bandOf(value, limits)}`} cx={((i + 0.5) / 96) * TILE.width} cy={y(value)} r={1.4} />
            ),
          )}
        </svg>
      </span>
      {day.metrics !== null && <ThinRangeBar metrics={day.metrics} />}
    </a>
  )
}

interface OverlayChartProps {
  readonly days: readonly DayReport[]
  readonly targets: TargetProfile
  readonly f: Formatter
}

export function OverlayChart({ days, targets, f }: OverlayChartProps) {
  const [minute, setMinute] = useState<number | null>(null)
  const values = days.flatMap((d) => d.quarters.filter((v) => v !== null))
  const axis = glucoseAxis(targets, Math.max(0, ...values), f)
  const slot = minute === null ? null : Math.min(95, Math.floor(minute / 15))
  const at = slot === null ? [] : days.flatMap((d) => (d.quarters[slot] == null ? [] : [d.quarters[slot]]))
  return (
    <figure className="chart">
      <p className="readout">
        {slot === null || at.length === 0 ? (
          <span className="muted">Touch the chart to see the spread at a time of day.</span>
        ) : (
          <><strong>{formatClock(slot * 15)}</strong> from {f.value(Math.min(...at))} to {f.glucose(Math.max(...at))} on {at.length} days</>
        )}
      </p>
      <Plot
        label={`${days.length} days drawn on the same 24 hours`}
        height={260}
        xRange={[0, 1440]}
        yRange={axis.range}
        xTicks={DAY_TICKS}
        yTicks={axis.ticks}
        target={axis.target}
        cursor={minute}
        onPoint={setMinute}
      >
        {(scale) =>
          days.map((d, i) => (
            <path key={d.day} className={i === days.length - 1 ? 'trace' : 'trace faint'} d={linePath(quarterPoints(d), scale)} />
          ))
        }
      </Plot>
      <ul className="legend">
        <li><span className="swatch line bg-series-1" />{days.length > 0 ? formatDay(days[days.length - 1]!.day) : 'Newest day'}</li>
        <li><span className="swatch line bg-muted" />Other days</li>
      </ul>
      <ChartTable columns={['Time', 'Lowest', 'Highest', 'Days']} rows={overlayRows(days, f)} />
    </figure>
  )
}

function overlayRows(days: readonly DayReport[], f: Formatter) {
  return HOURS.map((hour) => {
    const values = days.flatMap((d) => d.quarters.slice(hour * 4, hour * 4 + 4).filter((v) => v !== null))
    const count = days.filter((d) => d.quarters.slice(hour * 4, hour * 4 + 4).some((v) => v !== null)).length
    return {
      name: formatClock(hour * 60),
      cells: [...(values.length === 0 ? ['–', '–'] : [f.value(Math.min(...values)), f.value(Math.max(...values))]), String(count)],
    }
  })
}

interface HeatmapProps {
  readonly days: readonly DayReport[]
  readonly targets: TargetProfile
  readonly f: Formatter
}

function heatmapSummary(days: readonly DayReport[], f: Formatter): string {
  const hours = HOURS.flatMap((hour) => {
    const values = days.flatMap((d) => (d.hours[hour] == null ? [] : [d.hours[hour]]))
    return values.length === 0 ? [] : [{ hour, mean: mean(values) }]
  })
  if (hours.length === 0) return 'No data.'
  const highest = hours.reduce((a, b) => (b.mean > a.mean ? b : a))
  const lowest = hours.reduce((a, b) => (b.mean < a.mean ? b : a))
  const text = (h: { hour: number; mean: number }): string => `the hour from ${formatClock(h.hour * 60)} (${f.glucose(h.mean)})`
  return `Mean glucose is highest in ${text(highest)} and lowest in ${text(lowest)}.`
}

interface CellProps {
  readonly band: BandId
  readonly x: number
  readonly y: number
}

const CELL = { width: 12, height: 14 }

/** A square in the colour of its range. Lows point down and highs point up. */
function Cell({ band, x, y }: CellProps) {
  const middle = x + (CELL.width - 1) / 2
  const isLow = band === 'low' || band === 'veryLow'
  const isVery = band === 'veryLow' || band === 'veryHigh'
  const half = isVery ? 4 : 2.5
  const [base, tip] = isLow ? [y + 6.5 - half, y + 6.5 + half] : [y + 6.5 + half, y + 6.5 - half]
  return (
    <>
      <rect className={`dot-${band}`} x={x} y={y} width={CELL.width - 1} height={CELL.height - 1} />
      {band !== 'inRange' && (
        <path className={`cell-mark${isVery ? ' very' : ''}`} d={`M${middle - half} ${base}H${middle + half}L${middle} ${tip}Z`} />
      )}
    </>
  )
}

const LEGEND_BANDS: readonly BandId[] = ['veryLow', 'low', 'inRange', 'high', 'veryHigh']

function HeatmapLegend({ targets }: { readonly targets: TargetProfile }) {
  return (
    <ul className="legend">
      {LEGEND_BANDS.filter((band) => band !== 'veryHigh' || targets.veryHigh !== null).map((band) => (
        <li key={band}>
          <svg viewBox="0 0 11 13" aria-hidden="true"><Cell band={band} x={0} y={0} /></svg>
          {BAND_NAMES[band]}
        </li>
      ))}
      <li><svg viewBox="0 0 11 13" aria-hidden="true"><rect className="cell-empty" width={11} height={13} /></svg>No data</li>
    </ul>
  )
}

/** Mean glucose for each hour and day, coloured by range. The number is in the readout. */
export function Heatmap({ days, targets, f }: HeatmapProps) {
  const [picked, setPicked] = useState<{ readonly day: DayReport; readonly hour: number } | null>(null)
  const left = 52
  const width = left + 24 * CELL.width
  const height = days.length * CELL.height + 18
  const value = picked?.day.hours[picked.hour]
  return (
    <figure className="chart">
      <p className="readout">
        {picked === null ? (
          <span className="muted">Touch a square to see its value.</span>
        ) : (
          <><strong>{formatDay(picked.day.day)}, {formatClock(picked.hour * 60)}</strong> {value == null ? 'no data' : f.glucose(value)}</>
        )}
      </p>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Mean glucose by hour and day">
        {[0, 6, 12, 18].map((hour) => (
          <text key={hour} x={left + hour * CELL.width} y={10}>{formatClock(hour * 60)}</text>
        ))}
        {days.map((day, row) => (
          <g key={day.day}>
            {(row % 7 === 0 || days.length <= 14) && (
              <text x={0} y={18 + row * CELL.height + 10}>{formatShortDay(day.day)}</text>
            )}
            {day.hours.map((mgdl, hour) => {
              const [x, y] = [left + hour * CELL.width, 18 + row * CELL.height]
              const pick = (): void => setPicked({ day, hour })
              return (
                <g key={hour} onPointerEnter={pick} onPointerDown={pick}>
                  {mgdl === null
                    ? <rect className="cell-empty" x={x} y={y} width={CELL.width - 1} height={CELL.height - 1} />
                    : <Cell band={bandOf(mgdl, day.metrics?.targets ?? targets)} x={x} y={y} />}
                </g>
              )
            })}
          </g>
        ))}
      </svg>
      <HeatmapLegend targets={targets} />
      <figcaption>{heatmapSummary(days, f)}</figcaption>
      <ChartTable
        columns={['Day', ...HOURS.map((hour) => formatClock(hour * 60))]}
        rows={days.map((d) => ({ name: formatDay(d.day), cells: d.hours.map((v) => (v === null ? '–' : f.value(v))) }))}
      />
    </figure>
  )
}

interface TrendChartProps {
  readonly title: string
  readonly weeks: readonly WeekReport[]
  readonly valueOf: (week: WeekReport) => number | null
  readonly format: (value: number) => string
  /** Days with a profile change, drawn as vertical lines. */
  readonly changes: readonly DayNumber[]
}

export function TrendChart({ title, weeks, valueOf, format, changes }: TrendChartProps) {
  const points = weeks.map((w) => ({ x: (w.startDay + w.endDay + 1) / 2, y: valueOf(w), week: w }))
  const known = points.flatMap((p) => (p.y === null ? [] : [p.y]))
  if (known.length === 0) return <p className="muted">{title}: too little data.</p>
  const ticks = valueTicks(Math.max(...known), 2)
  const first = weeks[0]!.startDay
  const last = weeks[weeks.length - 1]!.endDay + 1
  const xTicks: readonly Tick[] = [
    { value: first, label: formatShortDay(first) },
    { value: last, label: formatShortDay(last - 1) },
  ]
  const ends = known.length === 1 ? format(known[0]!) : `from ${format(known[0]!)} to ${format(known[known.length - 1]!)}`
  return (
    <figure className="chart">
      <h3>{title}</h3>
      <Plot
        label={`${title} per week, ${ends}`}
        height={120}
        xRange={[first, last]}
        yRange={[0, ticks[ticks.length - 1]!.value]}
        xTicks={xTicks}
        yTicks={ticks}
      >
        {(scale) => (
          <>
            {changes.filter((d) => d >= first && d < last).map((day) => (
              <line key={day} className="cursor" strokeDasharray="3 3" x1={scale.x(day)} x2={scale.x(day)} y1={scale.top} y2={scale.bottom} />
            ))}
            <path className="trace" d={linePath(points, scale)} />
            {points.map((p) => p.y !== null && (
              <circle key={p.x} className="fill-1 mark" cx={scale.x(p.x)} cy={scale.y(p.y)} r={4.5}>
                <title>{`${formatPeriod(p.week)}: ${format(p.y)}`}</title>
              </circle>
            ))}
          </>
        )}
      </Plot>
      <figcaption className="small muted">Weekly values {ends}.</figcaption>
      <ChartTable
        columns={['Week', 'Value']}
        rows={points.map((p) => ({ name: formatPeriod(p.week), cells: [p.y === null ? '–' : format(p.y)] }))}
      />
    </figure>
  )
}

interface BasalChartProps {
  readonly hours: readonly BasalHour[]
}

export function BasalChart({ hours }: BasalChartProps) {
  const [minute, setMinute] = useState<number | null>(null)
  const ticks = valueTicks(Math.max(...hours.flatMap((h) => [h.delivered + h.smb, h.scheduled])), 3)
  const picked = minute === null ? undefined : hours[Math.min(23, Math.floor(minute / 60))]
  const total = (key: 'delivered' | 'scheduled' | 'smb'): string =>
    hours.reduce((sum, h) => sum + h[key], 0).toFixed(1)
  return (
    <figure className="chart">
      <p className="readout">
        {picked === undefined ? (
          <span className="muted">Touch the chart to see values.</span>
        ) : (
          <>
            <strong>{formatClock(picked.hour * 60)}</strong> basal {picked.delivered.toFixed(2)} U, SMB{' '}
            {picked.smb.toFixed(2)} U, scheduled {picked.scheduled.toFixed(2)} U
          </>
        )}
      </p>
      <Plot
        label="Insulin given by the loop, and scheduled basal, by hour of the day"
        height={200}
        xRange={[0, 1440]}
        yRange={[0, ticks[ticks.length - 1]!.value]}
        xTicks={DAY_TICKS}
        yTicks={ticks}
        cursor={minute}
        onPoint={setMinute}
      >
        {(scale) => {
          const width = Math.min(24, scale.x(60) - scale.x(0) - 2)
          return (
            <>
              {hours.map((h) => {
                const x = scale.x(h.hour * 60 + 30) - width / 2
                const basalTop = scale.y(h.delivered)
                return (
                  <g key={h.hour}>
                    <rect className="fill-1" x={x} width={width} y={basalTop} height={scale.bottom - basalTop} />
                    {h.smb > 0 && (
                      <rect className="fill-2" x={x} width={width} y={scale.y(h.delivered + h.smb)} height={Math.max(0, basalTop - scale.y(h.delivered + h.smb) - 1)} />
                    )}
                  </g>
                )
              })}
              <path
                className="median"
                d={linePath(hours.flatMap((h) => [
                  { x: h.hour * 60, y: h.scheduled },
                  { x: h.hour * 60 + 60, y: h.scheduled },
                ]), scale)}
              />
            </>
          )
        }}
      </Plot>
      <ul className="legend">
        <li><span className="swatch bg-series-1" />Delivered basal</li>
        <li><span className="swatch bg-series-2" />SMB</li>
        <li><span className="swatch line bg-median" />Scheduled basal</li>
      </ul>
      <figcaption>
        On an average day, {total('delivered')} U of basal and {total('smb')} U of SMB were delivered, and{' '}
        {total('scheduled')} U of basal was scheduled.
      </figcaption>
      <ChartTable
        columns={['Hour', 'Delivered', 'SMB', 'Scheduled']}
        rows={hours.map((h) => ({ name: formatClock(h.hour * 60), cells: [h.delivered, h.smb, h.scheduled].map((v) => v.toFixed(2)) }))}
      />
    </figure>
  )
}

interface MealChartProps {
  readonly meal: MealReport
  readonly f: Formatter
  readonly title: string
}

export function MealChart({ meal, f, title }: MealChartProps) {
  const known = meal.curve.flatMap((v) => (v === null ? [] : [v]))
  if (known.length < 2) return null
  const lowest = Math.min(-18, ...known)
  const highest = Math.max(54, ...known)
  const last = (meal.curve.length - 1) * 15
  const xTicks = Array.from({ length: Math.floor(last / 60) + 1 }, (_, h) => ({ value: h * 60, label: `${h} h` }))
  const yTicks = [0, 54, 108, 162].filter((v) => v <= highest).map((v) => ({ value: v, label: v === 0 ? '0' : `+${f.value(v)}` }))
  return (
    <figure className="chart">
      <Plot label={`Typical change in glucose after ${title}`} height={150} xRange={[0, last]} yRange={[lowest, highest]} xTicks={xTicks} yTicks={yTicks}>
        {(scale) => <path className="trace" d={linePath(meal.curve.map((y, i) => ({ x: i * 15, y })), scale)} />}
      </Plot>
      <ChartTable
        columns={['After the meal', 'Change']}
        rows={meal.curve.flatMap((v, i) => (i % 2 === 0 ? [{ name: formatDuration(i * 15), cells: [v === null ? '–' : f.change(v)] }] : []))}
      />
    </figure>
  )
}
