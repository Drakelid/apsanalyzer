import { useState } from 'react'
import { createCustomTargets, TARGETS, type TargetProblem } from '../../analysis/targets'
import type { TargetGoals, TargetKind, TargetProfile } from '../../analysis/types'
import { ALL_DATES, saveTargets } from '../state/targets'
import { todayHere } from '../state/today'
import { toMgdl, type Formatter } from '../text/format'
import { limitHints, problemText, TARGET_NAMES, targetRange } from '../text/targets'
import { DateField } from './DateField'
import { Field, Notice, Segments, Select } from './ui'

type Choice = Extract<TargetKind, 'general' | 'highRisk' | 'custom'>
type Scope = 'all' | 'from'
type LimitKey = 'lower' | 'upper' | 'veryHigh'

const CHOICES: readonly Choice[] = ['general', 'highRisk', 'custom']

const LIMIT_NAMES: readonly (readonly [LimitKey, string])[] = [
  ['lower', 'In range from'],
  ['upper', 'In range up to'],
  ['veryHigh', 'Very high above'],
]

const GOAL_NAMES: readonly (readonly [keyof TargetGoals, string])[] = [
  ['inRange', 'In range, more than %'],
  ['below', 'All lows, less than %'],
  ['veryLow', 'Very low, less than %'],
  ['above', 'All highs, less than %'],
  ['veryHigh', 'Very high, less than %'],
]

/** An empty field means that there is no such limit or goal. Text that is no number gives NaN. */
const numberOf = (text: string): number | null =>
  text.trim() === '' ? null : Number(text.trim().replace(',', '.'))

interface TargetFormProps {
  /** The targets that apply today, to start from. */
  readonly current: TargetProfile
  /** How many saved targets start on a date. They are deleted when new ones apply to all data. */
  readonly dated: number
  readonly f: Formatter
  readonly onEdit: () => void
  readonly onSaved: () => void
}

export function TargetForm({ current, dated, f, onEdit, onSaved }: TargetFormProps) {
  const [kind, setKind] = useState<Choice>(CHOICES.find((c) => c === current.kind) ?? 'general')
  const [limits, setLimits] = useState<Readonly<Record<LimitKey, string>>>({
    lower: f.value(current.lower),
    upper: f.value(current.upper),
    veryHigh: current.veryHigh === null ? '' : f.value(current.veryHigh),
  })
  const [goals, setGoals] = useState<Readonly<Record<keyof TargetGoals, string>>>({
    inRange: String(current.goals.inRange ?? ''),
    below: String(current.goals.below ?? ''),
    veryLow: String(current.goals.veryLow ?? ''),
    above: String(current.goals.above ?? ''),
    veryHigh: String(current.goals.veryHigh ?? ''),
  })
  const [scope, setScope] = useState<Scope>(dated > 0 ? 'from' : 'all')
  const [from, setFrom] = useState(todayHere())
  const [error, setError] = useState<string | null>(null)

  const limit = (key: LimitKey): number | null => {
    // A limit that was not touched is kept as it is, because the text for it is rounded.
    const old = current[key]
    if (old !== null && limits[key] === f.value(old)) return old
    const value = numberOf(limits[key])
    return value === null ? null : Math.round(toMgdl(value, f.unit))
  }

  const entered = (): TargetProfile | TargetProblem =>
    kind !== 'custom' ? TARGETS[kind] : createCustomTargets({
      lower: limit('lower') ?? NaN,
      upper: limit('upper') ?? NaN,
      veryHigh: limit('veryHigh'),
      goals: {
        inRange: numberOf(goals.inRange),
        below: numberOf(goals.below),
        veryLow: numberOf(goals.veryLow),
        above: numberOf(goals.above),
        veryHigh: numberOf(goals.veryHigh),
      },
    })

  const save = async (): Promise<void> => {
    const targets = entered()
    if (typeof targets === 'string') {
      setError(problemText(targets, f))
      return
    }
    try {
      await saveTargets(targets, scope === 'all' ? ALL_DATES : from)
      setError(null)
      onSaved()
    } catch {
      setError('The targets could not be saved. Try again.')
    }
  }

  const lower = limit('lower')
  return (
    <form className="stack" onChange={() => { setError(null); onEdit() }} onSubmit={(e) => { e.preventDefault(); void save() }}>
      <Select<Choice> label="Targets" value={kind} options={CHOICES.map((value) => ({ value, label: TARGET_NAMES[value] }))} onChange={setKind} />
      {kind === 'custom' ? (
        <>
          <fieldset>
            <legend>Limits, {f.unitLabel}</legend>
            <div className="columns">
              {LIMIT_NAMES.map(([key, name]) => (
                <Field key={key} label={name} hint={limitHints(f)[key]}>
                  {(ids) => <input {...ids} inputMode="decimal" autoComplete="off" value={limits[key]} onChange={(e) => setLimits({ ...limits, [key]: e.target.value })} />}
                </Field>
              ))}
            </div>
          </fieldset>
          {lower !== null && lower < TARGETS.general.lower && (
            <Notice kind="note">
              <p>
                Values from {f.value(lower)} to {f.glucose(TARGETS.general.lower)} will count as in range, and the
                app will not look for patterns of lows there. Agree on such a limit with your care team.
              </p>
            </Notice>
          )}
          <fieldset>
            <legend>Goals, share of the time</legend>
            <p className="small muted">Leave a goal empty if you do not want one.</p>
            <div className="columns">
              {GOAL_NAMES.map(([key, name]) => (
                <Field key={key} label={name}>
                  {(ids) => <input {...ids} inputMode="decimal" autoComplete="off" value={goals[key]} onChange={(e) => setGoals({ ...goals, [key]: e.target.value })} />}
                </Field>
              ))}
            </div>
          </fieldset>
        </>
      ) : (
        <p className="small muted">In range is {targetRange(TARGETS[kind], f)}. To enter other values, choose “{TARGET_NAMES.custom}”.</p>
      )}
      <div className="stack">
        <Segments<Scope>
          label="Apply to"
          value={scope}
          options={[{ value: 'all', label: 'All data' }, { value: 'from', label: 'From a date' }]}
          onChange={setScope}
        />
        {scope === 'from' && (
          <DateField label="Apply from" hint="Earlier days keep the targets they have." value={from} onChange={setFrom} />
        )}
        {scope === 'all' && dated > 0 && (
          <Notice kind="note"><p>This deletes your saved targets that start on a date, and past days are judged by the new ones.</p></Notice>
        )}
      </div>
      <div><button type="submit" className="primary">Save targets</button></div>
      {error !== null && <Notice kind="alert" live><p>{error}</p></Notice>}
    </form>
  )
}
