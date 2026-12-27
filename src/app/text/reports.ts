export const REPORTS = [
  { value: 'range', label: 'Time in range', note: 'How much of the time is low, in range and high' },
  { value: 'agp', label: 'Typical day (AGP)', note: 'All days drawn as one, with the usual spread' },
  { value: 'statistics', label: 'Statistics', note: 'Mean, variation, GMI and other figures' },
  { value: 'days', label: 'Daily profiles', note: 'A small chart for each day, week by week' },
  { value: 'overlay', label: 'Days on top of each other', note: 'The curves of single days in one chart' },
  { value: 'heatmap', label: 'Hours and days', note: 'At which hours lows and highs repeat' },
  { value: 'trends', label: 'Trends', note: 'Week by week, with your profile changes' },
  { value: 'episodes', label: 'Lows and highs', note: 'Each one, with its length and lowest or highest value' },
  { value: 'insulin', label: 'Insulin', note: 'Daily dose, and delivered against scheduled basal' },
  { value: 'meals', label: 'Meals', note: 'How glucose usually moves after each meal' },
] as const

export type ReportId = (typeof REPORTS)[number]['value']
