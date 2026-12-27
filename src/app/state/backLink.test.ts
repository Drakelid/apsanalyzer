import { describe, expect, it } from 'vitest'
import { backLink, screenOf } from './backLink'

describe('the screen of an address', () => {
  it.each([
    [[''], 'overview'],
    [['reports'], 'reports'],
    [['reports', 'agp'], 'report'],
    [['connections'], 'connections'],
    [['connections', 'new'], 'connection'],
    [['day', '2026-03-01'], 'day'],
    [['something-else'], 'overview'],
  ])('%j is %s', (route, screen) => {
    expect(screenOf(route)).toBe(screen)
  })
})

describe('the link back', () => {
  it('is missing on the screens in the tab bar', () => {
    for (const name of ['', 'reports', 'day', 'compare', 'more']) expect(backLink([name], null)).toBeNull()
  })

  it('leads to the screen above when nothing else is known', () => {
    expect(backLink(['insight', 'L1'], null)).toEqual({ route: [''], name: 'Overview' })
    expect(backLink(['reports', 'agp'], null)).toEqual({ route: ['reports'], name: 'All reports' })
    expect(backLink(['connections', 'new'], null)).toEqual({ route: ['connections'], name: 'Connections' })
    expect(backLink(['settings'], null)).toEqual({ route: ['more'], name: 'More' })
  })

  it('leads back to the insight or report that a day was opened from', () => {
    expect(backLink(['day', '2026-03-01'], ['insight', 'L1'])).toEqual({ route: ['insight', 'L1'], name: 'Insight' })
    expect(backLink(['day', '2026-03-01'], ['reports', 'episodes'])).toEqual({ route: ['reports', 'episodes'], name: 'Report' })
  })

  it('is missing on a day that was not opened from an insight or report', () => {
    expect(backLink(['day'], null)).toBeNull()
    expect(backLink(['day'], ['more'])).toBeNull()
  })

  it('is missing on the tabs, wherever the user was before', () => {
    for (const name of ['', 'reports', 'compare', 'more']) expect(backLink([name], ['insight', 'L1'])).toBeNull()
  })

  it('leads to the overview from settings that were opened there', () => {
    expect(backLink(['settings'], [''])).toEqual({ route: [''], name: 'Overview' })
    expect(backLink(['settings'], ['more'])).toEqual({ route: ['more'], name: 'More' })
    expect(backLink(['settings'], ['day'])).toEqual({ route: ['more'], name: 'More' })
  })
})
