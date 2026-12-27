import { useState } from 'react'
import type { DayDetail } from '../../analysis/reports'
import { MINUTE, type TagKind, type UserTag } from '../../analysis/types'
import { formatClock, minuteFromClock } from '../text/format'
import { Checkbox, Field, Section } from './ui'

interface DayTagsProps {
  readonly detail: DayDetail
  readonly minuteOf: (time: number) => number
  readonly tags: readonly UserTag[]
  readonly onChange: (kind: TagKind, time: number, isSet: boolean) => Promise<void>
}

/** Marks for things that no source records by itself. */
export function DayTags({ detail, minuteOf, tags, onChange }: DayTagsProps) {
  const [clock, setClock] = useState('17:00')
  const { start, end } = detail
  const exercise = tags.filter((t) => t.kind === 'exercise' && t.time >= start && t.time < end)
  const poorSleep = tags.find((t) => t.kind === 'poorSleep' && t.time >= start && t.time < end)
  const addExercise = (): void => {
    const minute = minuteFromClock(clock)
    if (minute === null) return
    // On days when the clocks change, the distance from midnight is off by the change.
    const guess = start + minute * MINUTE
    const time = guess + (minute - minuteOf(guess)) * MINUTE
    if (time >= start && time < end) void onChange('exercise', time, true)
  }
  return (
    <Section title="Your notes for this day">
      <Checkbox
        checked={poorSleep !== undefined}
        onChange={(isSet) => void onChange('poorSleep', poorSleep?.time ?? start, isSet)}
      >
        Slept badly
      </Checkbox>
      {exercise.map((t) => (
        <Checkbox key={t.id} checked onChange={() => void onChange('exercise', t.time, false)}>
          Exercise at {formatClock(minuteOf(t.time))}
        </Checkbox>
      ))}
      <form className="row at-bottom" onSubmit={(e) => { e.preventDefault(); addExercise() }}>
        <Field label="Exercise started at">
          {(ids) => <input {...ids} type="time" value={clock} onChange={(e) => setClock(e.target.value)} />}
        </Field>
        <button type="submit">Add exercise</button>
      </form>
    </Section>
  )
}
