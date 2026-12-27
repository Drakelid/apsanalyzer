/**
 * Thresholds for every insight rule. They are starting points chosen for this project, not clinical
 * standards, and are meant to be tuned on real data. Glucose is mg/dL.
 */
export const DEFAULT_CONFIG = {
  windowDays: 14,
  minCoverage: 0.7,
  highConfidenceCoverage: 0.85,
  minBlockCoverage: 0.7,
  maxShown: 5,

  recurringLow: { minDays: 3, minDaysShifted: 4, minSeenDays: 7 },
  lowAfterMeal: { minCount: 3, minShare: 0.2, afterMin: 30, marginMin: 60 },
  repeatedVeryLow: { minDays: 2 },
  veryHigh: { mgdl: 250, longMin: 180 },
  noInsulin: { longMin: 120 },
  highAfterLow: { minCount: 3, minShare: 0.3, withinMin: 120 },
  recurringHigh: { minShare: 0.5, minEligibleDays: 7 },
  mealRise: { minMeals: 7, minRise: 80, minRisePregnancy: 50 },
  bolusTiming: { earlyMin: 10, minPerGroup: 8, minDifference: 20, lowWithinMin: 180 },
  unannounced: { minRise: 54, withinMin: 60, noCarbsMin: 60, minCount: 5 },
  slowMeals: { minMeals: 7, minShare: 0.5, latePeakMin: 120, minLateRise: 30, minRise: 30 },
  carbsGone: { minCount: 3, minRise: 20 },
  earlyLowLateHigh: { minCount: 3, lowWithinMin: 120, highFromMin: 180, highToMin: 480 },
  fallingInsulin: { recentDays: 3, baselineDays: 7, lookbackDays: 21, minFall: 0.15, week: 20 },
  basal: { minDifference: 0.2, minShare: 0.6, minEligibleDays: 7, minFastingMin: 120 },
  overnight: { minDrift: 30, minShare: 0.6, minEligibleDays: 7 },
  insulinShift: { recentDays: 7, previousDays: 28, minChange: 0.2, minRecent: 5, minPrevious: 14 },
  siteAge: { minSites: 5, minDifference: 15, maxDays: 5 },
  profileChange: { minDays: 7, minDaysPregnancy: 5, maxDays: 14 },
  loop: { minUptime: 0.9, gapMin: 30, minGaps: 7 },
  exercise: { minCount: 3, minShare: 0.3, withinHours: 12 },
  improvement: { minDays: 10, minChange: 3 },
} as const

export type RuleConfig = typeof DEFAULT_CONFIG
