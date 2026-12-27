import { useState, type ReactNode } from 'react'
import { dayFromIso, dayToIso } from '../../analysis/time'
import type { DayNumber } from '../../analysis/types'
import { earliestDay, todayHere } from '../state/today'
import { Field } from './ui'

interface DateFieldProps {
  readonly label: string
  readonly hint?: ReactNode
  readonly hidesLabel?: boolean
  readonly value: DayNumber | null
  /** Ten years back and today, unless given. */
  readonly min?: DayNumber
  readonly max?: DayNumber
  readonly onChange: (day: DayNumber) => void
  /** Allows an empty field. */
  readonly onClear?: () => void
}

/**
 * Browsers report every key as a new date, such as the year 0002 on the way to 2026. What is typed
 * stays in the field, and only a date within the limits is passed on.
 */
export function DateField({ label, hint, hidesLabel, value, min, max, onChange, onClear }: DateFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const first = min ?? earliestDay()
  const last = max ?? todayHere()
  const type = (text: string): void => {
    setDraft(text)
    if (text === '') {
      onClear?.()
      return
    }
    const day = dayFromIso(text)
    if (Number.isFinite(day) && day >= first && day <= last && day !== value) onChange(day)
  }
  return (
    <Field label={label} hint={hint} hidesLabel={hidesLabel}>
      {(ids) => (
        <input
          {...ids}
          type="date"
          min={dayToIso(first)}
          max={dayToIso(last)}
          value={draft ?? (value === null ? '' : dayToIso(value))}
          onChange={(e) => type(e.target.value)}
          onBlur={() => setDraft(null)}
        />
      )}
    </Field>
  )
}
