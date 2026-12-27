import type {
  CaveatId,
  DataType,
  Factor,
  Insight,
  InsightCategory,
  RuleOutcome,
  TopicId,
} from '../../analysis/types'
import { formatClock, formatDuration, formatPercent, formatShortDay, plural, signed, type Formatter } from './format'

/**
 * Wording of the insights. Never write a dose, a setting value or which way to change a setting.
 * A test checks this file for such phrases.
 */

export interface InsightText {
  readonly title: string
  readonly finding: string
}

type Params = Insight['params']

const num = (params: Params, key: string): number => Number(params[key] ?? 0)

const MEALS: Readonly<Record<string, string>> = {
  breakfast: 'breakfast',
  lunch: 'lunch',
  dinner: 'dinner',
  night: 'night-time meals',
}

function block(insight: Insight): string {
  return `${formatClock(insight.blockStartMin ?? 0)} and ${formatClock(insight.blockEndMin ?? 1440)}`
}

function lowsText(i: Insight, f: Formatter): InsightText {
  const { params: p } = i
  const also = num(p, 'alsoHighDays')
  const title = also > 0 ? `Large swings between ${block(i)}` : `Lows between ${block(i)}`
  const lows =
    `You went below ${f.glucose(num(p, 'limit'))} on ${num(p, 'days')} of ` +
    `${num(p, 'windowDays')} days, for ${formatDuration(num(p, 'averageMinutes'))} on average.`
  const highs = also > 0 ? ` Glucose was often high at the same time of day on ${plural(also, 'other day')}.` : ''
  return { title, finding: lows + highs }
}

function mealRiseText(p: Params, f: Formatter): InsightText {
  const meal = MEALS[String(p.period)] ?? 'meals'
  const late = num(p, 'lateRise')
  const kind = p.slow === true ? ' marked as slowly absorbed' : ''
  return {
    title: `Large rise after ${meal}`,
    finding:
      `Glucose typically rose ${f.glucose(num(p, 'rise'))} after ${meal}${kind}, across ` +
      `${plural(num(p, 'meals'), 'meal')}. The peak came about ${formatDuration(num(p, 'peakAfterMin'))} after eating.` +
      (late >= 30 ? ` It then often rose again by about ${f.glucose(late)} after three hours.` : ''),
  }
}

function profileChangeText(p: Params, f: Formatter): InsightText {
  const parts = [
    p.inRangeClear === true ? `time in range changed by ${signed(num(p, 'inRange'))} percentage points` : null,
    p.belowClear === true ? `time below range changed by ${signed(num(p, 'below'), 1)} percentage points` : null,
    p.meanClear === true ? `mean glucose changed by ${f.change(num(p, 'mean'))}` : null,
  ].filter((part) => part !== null)
  const days = `${num(p, 'daysBefore')} days before with ${num(p, 'daysAfter')} days after`
  return {
    title: `Since the profile change on ${formatShortDay(num(p, 'changeDay'))}`,
    finding:
      parts.length === 0
        ? `No clear difference yet, comparing ${days}. Chance could explain what is seen so far.`
        : `Comparing ${days}: ${parts.join(', ')}.`,
  }
}

function fallingInsulinText(p: Params): InsightText {
  const fall = `Your daily insulin use over the last three days is ${num(p, 'percent')}% below its recent highest week.`
  // Draft wording. It must be approved in the clinical review before pregnancy mode is released.
  return p.contactToday === true
    ? {
        title: 'Your insulin use has dropped',
        finding: `${fall} Contact your pregnancy care team today, even if you feel well.`,
      }
    : {
        title: 'Your insulin use has dropped',
        finding:
          `${fall} Needs often fall early in pregnancy, and the risk of lows is then higher. ` +
          'Let your pregnancy care team know.',
      }
}

export function insightText(insight: Insight, f: Formatter): InsightText {
  const { params: p } = insight
  switch (insight.ruleId) {
    case 'L1':
      return lowsText(insight, f)
    case 'L2':
      return {
        title: 'Lows some hours after meals',
        finding:
          `A low followed ${num(p, 'count')} of ${num(p, 'meals')} meals, about ` +
          `${num(p, 'averageHours').toFixed(1)} hours after eating on average.`,
      }
    case 'L3':
      return {
        title: 'High after treating a low',
        finding:
          `Glucose went above range within two hours of ${num(p, 'count')} of ${num(p, 'lows')} lows. ` +
          `The typical peak was ${f.glucose(num(p, 'typicalPeak'))}.`,
      }
    case 'H1':
      return {
        title: `High between ${block(insight)}`,
        finding:
          `Glucose was mostly above ${f.glucose(num(p, 'limit'))} on ${num(p, 'days')} of ` +
          `${num(p, 'windowDays')} days, typically around ${f.glucose(num(p, 'typical'))}.`,
      }
    case 'H2':
      return mealRiseText(p, f)
    case 'H3':
      return {
        title: 'Bolus timing and the rise after meals',
        finding:
          `Meals where you bolused at least ${num(p, 'minutes')} minutes before eating rose ` +
          `${f.glucose(num(p, 'difference'))} less than the others ` +
          `(${num(p, 'early')} compared with ${num(p, 'later')} meals).`,
      }
    case 'H4':
      return {
        title: 'Fast rises without recorded carbs',
        finding:
          `Glucose rose quickly ${num(p, 'count')} times on ${plural(num(p, 'days'), 'day')} with no carbs recorded nearby. ` +
          'Some of these may be meals that were not entered.',
      }
    case 'M1':
      return {
        title: 'Meals seem to be absorbed slowly',
        finding:
          `${num(p, 'count')} of ${num(p, 'meals')} meals peaked late or rose a second time. ` +
          `The typical peak came ${formatDuration(num(p, 'peakAfterMin'))} after eating. ` +
          'Slow absorption is one possible explanation.',
      }
    case 'M2':
      return {
        title: 'Early low, then late high after meals',
        finding:
          `After ${plural(num(p, 'count'), 'meal')}, a low came about ${formatDuration(num(p, 'lowAfterMin'))} after eating, ` +
          `followed by a high about ${formatDuration(num(p, 'highAfterMin'))} after eating. ` +
          'Slow absorption is one possible explanation. If this keeps happening, raise it with your care team.',
      }
    case 'N1':
      return fallingInsulinText(p)
    case 'B1':
      return {
        title: `The loop often compensates between ${block(insight)}`,
        finding:
          `With no food or manual boluses active, the loop delivered ${num(p, 'percent')}% ` +
          `${p.direction === 'more' ? 'more' : 'less'} insulin than the scheduled basal on ${plural(num(p, 'days'), 'day')}.` +
          (p.isFlat === true ? ' Glucose stayed fairly flat, so the glucose graph alone does not show this.' : ''),
      }
    case 'B2':
      return {
        title: `Glucose drifts ${p.direction === 'up' ? 'up' : 'down'} overnight`,
        finding:
          `On ${num(p, 'nights')} of ${num(p, 'eligible')} nights without late food or boluses, glucose ` +
          `${p.direction === 'up' ? 'rose' : 'fell'} by about ${f.glucose(num(p, 'drift'))} between midnight and 06:00.`,
      }
    case 'T1':
      return {
        title: 'Your daily insulin use has shifted',
        finding:
          `The last 7 days of the period averaged ${num(p, 'percent')}% ${p.direction === 'up' ? 'more' : 'less'} insulin per day than ` +
          `the 28 days before (${num(p, 'recent').toFixed(1)} U compared with ${num(p, 'previous').toFixed(1)} U).`,
      }
    case 'S1':
      return {
        title: 'Glucose rises as the infusion site gets older',
        finding:
          `From day three, mean glucose was ${f.glucose(num(p, 'difference'))} higher than on the first two days, ` +
          `across ${plural(num(p, 'sites'), 'site')}.`,
      }
    case 'C1':
      return profileChangeText(p, f)
    case 'O1':
      return {
        title: 'The loop ran less than expected',
        finding:
          `The loop was closed and reporting ${num(p, 'percent')}% of the time, with ` +
          `${plural(num(p, 'gaps'), 'gap')} of 30 minutes or more` +
          (num(p, 'gaps') > 0 ? `. The longest lasted ${formatDuration(num(p, 'longestHours') * 60)}.` : '.'),
      }
    case 'E1':
      return {
        title: 'Lows after exercise',
        finding:
          `A low followed ${num(p, 'count')} of ${num(p, 'sessions')} recorded exercise sessions, about ` +
          `${num(p, 'averageHours').toFixed(1)} hours later on average.`,
      }
    case 'P1':
      return {
        title: 'Time in range has improved',
        finding:
          `You spent ${formatPercent(num(p, 'now'))} of the last two weeks of the period in range, ` +
          `${Math.round(num(p, 'points'))} percentage points more than the two weeks before, without more lows.`,
      }
  }
}

/** Whether the text of an insight mentions or implies a health condition the user may want to keep out. */
export function revealsContext({ ruleId, params, caveats }: Insight): boolean {
  return (
    ruleId === 'N1' || ruleId === 'M1' || ruleId === 'M2' ||
    params.slow === true ||
    caveats.includes('pregnancyChange') || caveats.includes('slowAbsorption')
  )
}

export const TOPICS: Readonly<Record<TopicId, string>> = {
  basal: 'basal rates at this time of day',
  isf: 'insulin sensitivity factor (ISF)',
  carbRatio: 'carb ratio',
  corrections: 'manual corrections',
  mealTiming: 'timing of meal boluses',
  mealType: 'types of meal, such as those high in fat or protein',
  carbEntry: 'how carbs are counted and entered',
  lowTreatment: 'how lows are treated',
  siteChange: 'how often the infusion site is changed',
  loopConnection: 'connection between phone, pump and sensor',
  exercise: 'plans for exercise',
  overall: 'your overall insulin settings',
}

const FACTOR_TEXT: Readonly<Record<Factor['id'], string>> = {
  correction: 'a manual correction was given in the four hours before',
  basalReduced: 'the loop had already reduced basal in the hour before',
  recentSmb: 'the loop gave small automatic boluses (SMB) in the two hours before',
  tempTarget: 'a temporary target was active',
  exercise: 'exercise was recorded in the 12 hours before',
  afterMeal: 'a meal was still being absorbed',
  carbsGone:
    'the loop had stopped counting carbs on board while glucose was still going up, so its carb count may have been too low',
}

export function factorText({ id, count, total }: Factor): string {
  return `In ${count} of ${total} cases, ${FACTOR_TEXT[id]}.`
}

export const CAVEATS: Readonly<Record<CaveatId, string>> = {
  missingCarbs: 'Some meals may be missing from your records, which makes this less certain.',
  mixedSettings: 'Your profile changed during these days, so old and new settings are mixed.',
  compression: 'At least one of these lows may be a false reading from lying on the sensor. You can exclude it in the day view.',
  hiddenSettings:
    'Some AAPS settings, such as SMB limits, sensitivity detection and loop algorithm, may not reach this app. A change in them could also explain this.',
  pregnancyChange: 'Pregnancy itself changes insulin needs and may explain the difference.',
  slowAbsorption: 'Meals marked as slowly absorbed use a longer window.',
  treatmentCarbs: 'Carbs taken for the low may have added to the later high.',
  coverage: 'Sensor data is missing for part of this period.',
  concentration: 'Insulin of another strength than U100 is in use, so totals may be wrong.',
}

export const CATEGORIES: Readonly<Record<InsightCategory, string>> = {
  urgent: 'Important',
  low: 'Lows',
  loop: 'Loop',
  high: 'Highs',
  settings: 'Settings',
  information: 'Information',
  improvement: 'Improvement',
}

export const DATA_TYPES: Readonly<Record<DataType, string>> = {
  glucose: 'glucose',
  insulin: 'insulin',
  carbs: 'carbs',
  profiles: 'profiles',
  loop: 'loop status',
}

export const RULE_NAMES: Readonly<Record<Insight['ruleId'], string>> = {
  L1: 'Lows at a time of day',
  L2: 'Lows after meals',
  L3: 'Highs after lows',
  H1: 'Highs at a time of day',
  H2: 'Rise after meals',
  H3: 'Bolus timing',
  H4: 'Rises without carbs',
  M1: 'Slow absorption',
  M2: 'Early low, late high',
  N1: 'Falling insulin needs',
  B1: 'Loop compensating',
  B2: 'Overnight drift',
  T1: 'Daily insulin use',
  S1: 'Infusion site age',
  C1: 'Effect of a profile change',
  O1: 'Loop uptime',
  E1: 'Lows after exercise',
  P1: 'Improvement',
}

/** The kinds of data whose absence kept a check from being made. */
export function missingTypes(results: readonly { readonly outcome: RuleOutcome }[]): readonly DataType[] {
  const reasons = new Set<string>(results.flatMap(({ outcome }) => (outcome.kind === 'notEnoughData' ? [outcome.reason] : [])))
  return (Object.keys(DATA_TYPES) as DataType[]).filter((type) => reasons.has(type))
}

/** Says why a check gave no insight, so that missing data never looks like good news. */
export function outcomeText(outcome: RuleOutcome): string {
  switch (outcome.kind) {
    case 'found':
      return 'Found'
    case 'noPattern':
      return 'Checked, no pattern found'
    case 'suppressed':
      return outcome.reason === 'pregnancy'
        ? 'Not used during pregnancy'
        : 'Not used, because some meals are absorbed slowly'
    case 'notEnoughData':
      if (outcome.reason === 'coverage') return 'Could not check: too many gaps in the glucose data'
      if (outcome.reason === 'events') return 'Could not check: too few suitable meals, nights or events'
      if (outcome.reason === 'days') return 'Could not check: too few days with complete data'
      return `Could not check: ${DATA_TYPES[outcome.reason]} data is missing or incomplete`
  }
}
