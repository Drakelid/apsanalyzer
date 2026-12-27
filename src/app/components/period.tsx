import { createContext, useContext, useState, type ReactNode } from 'react'
import type { DayNumber, Period } from '../../analysis/types'
import { todayHere } from '../state/today'
import { DateField } from './DateField'
import { Segments } from './ui'

export type PeriodChoice = number | Period

interface PeriodState {
  readonly period: PeriodChoice
  readonly setPeriod: (period: PeriodChoice) => void
}

const PeriodContext = createContext<PeriodState>({ period: 14, setPeriod: () => {} })

interface PeriodProviderProps {
  /** Used until the user chooses a period, also when it changes. */
  readonly initial: number
  readonly children: ReactNode
}

/** The chosen period is shared, so that it stays the same when moving between reports. */
export function PeriodProvider({ initial, children }: PeriodProviderProps) {
  const [chosen, setChosen] = useState<PeriodChoice | null>(null)
  return <PeriodContext value={{ period: chosen ?? initial, setPeriod: setChosen }}>{children}</PeriodContext>
}

export function usePeriod(): PeriodState {
  return useContext(PeriodContext)
}

const LENGTHS = [7, 14, 30, 90]
const CUSTOM = 0

/** Must stay on screen while results load, or the control in use would lose focus. */
export function PeriodPicker() {
  const { period, setPeriod } = usePeriod()
  const today = todayHere()
  const isCustom = typeof period !== 'number'
  return (
    <div className="stack no-print">
      <div className="days-picker">
        <span aria-hidden="true">Days</span>
        <Segments
          label="Days to show"
          value={isCustom ? CUSTOM : period}
          options={[
            ...LENGTHS.map((days) => ({ value: days, label: String(days) })),
            { value: CUSTOM, label: 'Custom' },
          ]}
          onChange={(days) => setPeriod(days === CUSTOM ? { startDay: today - 13, endDay: today } : days)}
        />
      </div>
      {isCustom && <PeriodFields period={period} onChange={setPeriod} />}
    </div>
  )
}

interface PeriodFieldsProps {
  readonly period: Period
  readonly onChange: (period: Period) => void
}

const MAX_DAYS = 366

/**
 * Two dates that always form a valid period. Typing "12" as the month passes through January, so the
 * other date is always worked out from the period as it was when the typing began.
 */
export function PeriodFields({ period, onChange }: PeriodFieldsProps) {
  const [before, setBefore] = useState<Period | null>(null)
  const change = (key: keyof Period, day: DayNumber): void => {
    const next = { ...(before ?? period), [key]: day }
    const startDay = key === 'endDay' ? Math.min(next.startDay, day) : next.startDay
    const endDay = key === 'startDay' ? Math.max(next.endDay, day) : next.endDay
    onChange({ startDay: Math.max(startDay, endDay - MAX_DAYS + 1), endDay })
  }
  return (
    <div className="columns" onFocus={() => setBefore(period)} onBlur={() => setBefore(null)}>
      <DateField label="First day" value={period.startDay} onChange={(day) => change('startDay', day)} />
      <DateField label="Last day" value={period.endDay} onChange={(day) => change('endDay', day)} />
    </div>
  )
}
