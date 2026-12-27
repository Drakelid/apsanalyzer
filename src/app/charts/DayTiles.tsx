import { bandOf } from '../../analysis/metrics'
import type { DayReport } from '../../analysis/reports'
import { dayToIso, weekdayOf } from '../../analysis/time'
import type { DayNumber, TargetProfile } from '../../analysis/types'
import { pathTo } from '../state/router'
import { formatDay, formatDayOfMonth, formatPercent, formatShortDay } from '../text/format'
import { ThinRangeBar } from './RangeBar'

export const dayPath = (day: DayNumber): string => pathTo('day', dayToIso(day))

interface DayCurveProps {
  readonly day: DayReport
  readonly limits: TargetProfile
  readonly height: number
  readonly radius: number
}

const WIDTH = 140
const LOWEST = 40
const HIGHEST = 300

function DayCurve({ day, limits, height, radius }: DayCurveProps) {
  const y = (mgdl: number): number =>
    height - ((Math.min(HIGHEST, Math.max(LOWEST, mgdl)) - LOWEST) / (HIGHEST - LOWEST)) * height
  return (
    <span className="chart">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} aria-hidden="true">
        <rect className="target" width={WIDTH} y={y(limits.upper)} height={y(limits.lower) - y(limits.upper)} />
        {day.quarters.map((value, i) =>
          value === null ? null : (
            <circle key={i} className={`dot-${bandOf(value, limits)}`} cx={((i + 0.5) / 96) * WIDTH} cy={y(value)} r={radius} />
          ),
        )}
      </svg>
    </span>
  )
}

interface DayTileProps {
  readonly day: DayReport
  /** Used for days without data, which have no targets of their own. */
  readonly targets: TargetProfile
}

const shareOf = ({ metrics }: DayReport): string => (metrics === null ? '–' : formatPercent(metrics.inRange))

function SpokenShare({ day }: { readonly day: DayReport }) {
  return <span className="visually-hidden">{day.metrics === null ? ' no data' : ' in range'}</span>
}

/** One day with its date, for a list of chosen days. */
export function DayTile({ day, targets }: DayTileProps) {
  return (
    <a className="day-tile" href={dayPath(day.day)}>
      <span className="day-name">
        <span>{formatDay(day.day)}</span>
        <span>{shareOf(day)}<SpokenShare day={day} /></span>
      </span>
      <DayCurve day={day} limits={day.metrics?.targets ?? targets} height={56} radius={1.4} />
      {day.metrics !== null && <ThinRangeBar metrics={day.metrics} />}
    </a>
  )
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Mondays and the first of a month carry the month, the others only the day. */
function CalendarDay({ day, targets }: DayTileProps) {
  const isMarked = weekdayOf(day.day) === 0 || formatDayOfMonth(day.day) === '1'
  return (
    <a className="day-tile" href={dayPath(day.day)}>
      <span className="visually-hidden">{formatDay(day.day)}, {shareOf(day)}<SpokenShare day={day} /></span>
      <span className="day-name" aria-hidden="true">
        <span>{isMarked ? formatShortDay(day.day) : formatDayOfMonth(day.day)}</span>
        <span>{shareOf(day)}</span>
      </span>
      <DayCurve day={day} limits={day.metrics?.targets ?? targets} height={90} radius={3} />
      {day.metrics !== null && <ThinRangeBar metrics={day.metrics} />}
    </a>
  )
}

interface DayCalendarProps {
  readonly days: readonly DayReport[]
  readonly targets: TargetProfile
}

/** Weeks from Monday to Sunday, the newest first, so that weekdays can be compared down a column. */
export function DayCalendar({ days, targets }: DayCalendarProps) {
  const byDay = new Map(days.map((d) => [d.day, d]))
  const mondays = [...new Set(days.map((d) => d.day - weekdayOf(d.day)))].sort((a, b) => b - a)
  return (
    <div className="calendar">
      {WEEKDAYS.map((name) => <span key={name} className="weekday" aria-hidden="true">{name}</span>)}
      {mondays.flatMap((monday) =>
        WEEKDAYS.map((_, i) => {
          const day = byDay.get(monday + i)
          return day === undefined
            ? <span key={monday + i} />
            : <CalendarDay key={monday + i} day={day} targets={targets} />
        }),
      )}
    </div>
  )
}
