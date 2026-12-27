import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { TARGET_LIMITS, TARGETS } from '../../analysis/targets'
import { dayFromIso, dayToIso } from '../../analysis/time'
import type { TargetKind, TargetProfile } from '../../analysis/types'
import type { StoredTarget } from '../../data/db'
import { dataChanged } from '../state/analysis'
import { db, useFormatter } from '../state/database'
import { ALL_DATES } from '../state/targets'
import { todayHere } from '../state/today'
import { formatShortDay, toMgdl } from '../text/format'
import { TARGET_NAMES, targetRange } from '../text/targets'
import { Field, Section, Select } from './ui'

type Choice = Extract<TargetKind, 'general' | 'highRisk' | 'custom'>

const CHOICES: readonly Choice[] = ['general', 'highRisk', 'custom']
const VERY_HIGH_ABOVE = 250

/** One mg/dL of tolerance, because 6.7 and 16.7 mmol/L convert to slightly more than 120 and 300. */
const isWithin = (value: number, [least, most]: readonly [number, number]): boolean =>
  value >= least - 1 && value <= most + 1

const clamp = (value: number, [least, most]: readonly [number, number]): number =>
  Math.min(most, Math.max(least, value))

/** Returns null when the limits make no sense. Goals can be left empty. */
function customTargets(lower: number, upper: number, inRange: string, below: string): TargetProfile | null {
  const isValid = isWithin(lower, TARGET_LIMITS.lower) && isWithin(upper, TARGET_LIMITS.upper) && lower < upper
  const goal = (text: string): number | null | undefined => {
    if (text.trim() === '') return null
    const value = Number(text)
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined
  }
  const inRangeGoal = goal(inRange)
  const belowGoal = goal(below)
  if (!isValid || inRangeGoal === undefined || belowGoal === undefined) return null
  return {
    kind: 'custom',
    lower: clamp(lower, TARGET_LIMITS.lower),
    upper: clamp(upper, TARGET_LIMITS.upper),
    veryHigh: upper < VERY_HIGH_ABOVE ? VERY_HIGH_ABOVE : null,
    goals: { inRange: inRangeGoal, below: belowGoal, veryLow: 1, above: null, veryHigh: null },
  }
}

/** Targets have a start date, so that old results keep the targets that applied at the time. */
export function TargetSettings() {
  const f = useFormatter()
  const saved = useLiveQuery(() => db.targets.toArray(), []) ?? []
  const sorted = [...saved].sort((a, b) => b.startDay - a.startDay)
  const remove = (target: StoredTarget): void => void db.targets.delete(target.id).then(dataChanged)
  return (
    <Section title="Glucose targets">
      {sorted.length === 0 ? (
        <p>{TARGET_NAMES.general}, {targetRange(TARGETS.general, f)}</p>
      ) : (
        <ul className="items">
          {sorted.map((t) => (
            <li key={t.id} className="row">
              <span>
                {TARGET_NAMES[t.targets.kind]}, {targetRange(t.targets, f)}, {t.startDay === ALL_DATES ? 'for all dates' : `from ${formatShortDay(t.startDay)}`}
              </span>
              <button type="button" className="plain" onClick={() => remove(t)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary>Change targets</summary>
        {/* The limits typed in one unit mean something else in the other. */}
        <TargetForm key={f.unit} />
      </details>
    </Section>
  )
}

function TargetForm() {
  const f = useFormatter()
  const [kind, setKind] = useState<Choice>('general')
  const [from, setFrom] = useState(dayToIso(todayHere()))
  const [lower, setLower] = useState(f.value(70))
  const [upper, setUpper] = useState(f.value(180))
  const [inRange, setInRange] = useState('70')
  const [below, setBelow] = useState('4')
  const [message, setMessage] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    const startDay = dayFromIso(from)
    const limit = (text: string): number => Math.round(toMgdl(Number(text.replace(',', '.')), f.unit))
    const targets = kind === 'custom' ? customTargets(limit(lower), limit(upper), inRange, below) : TARGETS[kind]
    if (targets === null || !Number.isFinite(startDay)) {
      setMessage(`Enter a lower limit from ${f.value(54)} to ${f.value(120)} and an upper limit from ${f.value(101)} to ${f.value(300)} ${f.unitLabel}.`)
      return
    }
    await db.targets.put({ id: `from-${startDay}`, startDay, endDay: null, targets })
    dataChanged()
    setMessage('Targets saved.')
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <Select<Choice> label="Targets" value={kind} options={CHOICES.map((value) => ({ value, label: TARGET_NAMES[value] }))} onChange={setKind} />
      {kind === 'custom' && (
        <div className="columns">
          <Field label={`Lower limit, ${f.unitLabel}`}>{(ids) => <input {...ids} inputMode="decimal" value={lower} onChange={(e) => setLower(e.target.value)} />}</Field>
          <Field label={`Upper limit, ${f.unitLabel}`}>{(ids) => <input {...ids} inputMode="decimal" value={upper} onChange={(e) => setUpper(e.target.value)} />}</Field>
          <Field label="Goal in range, %">{(ids) => <input {...ids} inputMode="numeric" value={inRange} onChange={(e) => setInRange(e.target.value)} />}</Field>
          <Field label="Goal below range, %">{(ids) => <input {...ids} inputMode="numeric" value={below} onChange={(e) => setBelow(e.target.value)} />}</Field>
        </div>
      )}
      <Field label="Apply from">{(ids) => <input {...ids} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
      <div><button type="submit">Save targets</button></div>
      {message !== null && <p role="status">{message}</p>}
    </form>
  )
}
