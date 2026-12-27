export type Route = readonly string[]

export type ScreenId =
  | 'overview' | 'insight' | 'reports' | 'report' | 'day' | 'compare' | 'more'
  | 'connections' | 'connection' | 'context' | 'settings' | 'print'

const PLAIN_SCREENS: readonly ScreenId[] = ['insight', 'day', 'compare', 'more', 'context', 'settings', 'print']

export function screenOf([name = '', first]: Route): ScreenId {
  if (name === 'reports') return first === undefined ? 'reports' : 'report'
  if (name === 'connections') return first === undefined ? 'connections' : 'connection'
  return PLAIN_SCREENS.find((id) => id === name) ?? 'overview'
}

export interface BackLink {
  readonly route: Route
  readonly name: string
}

const MORE: BackLink = { route: ['more'], name: 'More' }

/** The screen above each screen that is not in the tab bar. */
const PARENTS: Partial<Record<ScreenId, BackLink>> = {
  insight: { route: [''], name: 'Overview' },
  report: { route: ['reports'], name: 'All reports' },
  connection: { route: ['connections'], name: 'Connections' },
  connections: MORE,
  context: MORE,
  settings: MORE,
  print: MORE,
}

/** Screens with links into others. It is more useful to return to them than to the screen above. */
const ORIGINS: Partial<Record<ScreenId, string>> = { overview: 'Overview', insight: 'Insight', report: 'Report' }

/**
 * Where the link at the top of a screen leads. An app on the home screen of an iPhone has no back
 * button, so every screen that is not in the tab bar needs one.
 */
export function backLink(route: Route, origin: Route | null): BackLink | null {
  const screen = screenOf(route)
  const parent = PARENTS[screen] ?? null
  // The day is in the tab bar, but is also opened from insights and reports.
  if (origin === null || (parent === null && screen !== 'day')) return parent
  const name = ORIGINS[screenOf(origin)]
  return name === undefined ? parent : { route: origin, name }
}
