import { runInsights, type InsightReport } from '../engine'
import type { AnalysisInput, HealthContext, Insight, RuleId, RuleOutcome } from '../types'
import { at, carbs, FIRST_DAY, glucose, input, manual, range } from './builder'

export function outcome(report: InsightReport, id: RuleId): RuleOutcome {
  return report.results.find((r) => r.ruleId === id)!.outcome
}

export function insight(data: AnalysisInput, id: RuleId): Insight | undefined {
  return runInsights(data).insights.find((i) => i.ruleId === id)
}

export const lowAt = (hour: number, days: readonly number[]) => (day: number, minute: number): number =>
  days.includes(day) && minute >= hour * 60 && minute < hour * 60 + 40 ? 58 : 120

export const pregnancy = (startDay: number, dueDay: number | null = null): HealthContext => ({
  id: 'p',
  kind: 'pregnancy',
  diabetesType: 'type1',
  startDay: FIRST_DAY + startDay,
  endDay: null,
  dueDay: dueDay === null ? null : FIRST_DAY + dueDay,
})

export const slow: HealthContext = {
  id: 's',
  kind: 'slowAbsorption',
  windowHours: 6,
  startDay: FIRST_DAY,
  endDay: null,
}

/** One meal a day at noon with a chosen curve after it. */
export function mealDays(days: number, curve: (minutesAfter: number, day: number) => number): AnalysisInput {
  return input(days, {
    glucose: glucose(days, (day, minute) => 110 + curve(minute - 720, day)),
    carbs: range(days).map((d) => carbs(at(d, 12))),
    boluses: range(days).map((d) => manual(at(d, 12))),
  })
}
