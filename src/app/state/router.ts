import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { backLink, screenOf, type BackLink, type Route, type ScreenId } from './backLink'

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return ''
  }
}

const routeOf = (hash: string): Route => hash.replace(/^#\/?/, '').split('/').map(safeDecode)

export function pathTo(...parts: readonly string[]): string {
  return `#/${parts.map(encodeURIComponent).join('/')}`
}

export function navigate(...parts: readonly string[]): void {
  window.location.hash = pathTo(...parts)
}

/** An address is written in one way, because the app also starts without anything after its own address. */
const addressOf = (hash: string): string => pathTo(...routeOf(hash))

/** Kept with each entry in the browser history. A new entry has none yet. */
interface Entry {
  /** The screen with the link that was used, or null for the tab bar. */
  readonly origin: Route | null
}

function isEntry(state: unknown): state is Entry {
  return typeof state === 'object' && state !== null && 'origin' in state
}

interface Place extends Entry {
  readonly position: number
}

/** How each address was left, for when the user comes back to it. */
const places = new Map<string, Place>()
let current: Entry = isEntry(window.history.state) ? window.history.state : { origin: null }
/** True when the user came back to a screen, with the link at its top or with the browser. */
let isReturn = false
/** Set when a link that is not an ordinary one is used. */
let marked: { readonly kind: 'back' | 'tab'; readonly address: string } | null = null

function noteNavigation(event: HashChangeEvent): void {
  const left = new URL(event.oldURL).hash
  const [previous, next] = [routeOf(left), routeOf(window.location.hash)]
  const address = pathTo(...next)
  places.set(addressOf(left), { ...current, position: window.scrollY })

  const known: unknown = window.history.state
  const kind = marked?.address === address ? marked.kind : null
  marked = null
  isReturn = kind === 'back' || isEntry(known)
  if (isEntry(known)) current = known
  else if (kind === 'back') current = { origin: places.get(address)?.origin ?? null }
  else if (kind === 'tab') current = { origin: null }
  else if (screenOf(previous) !== screenOf(next)) current = { origin: previous }
  window.history.replaceState(current, '')
}

// Added before any screen listens, so that the old screen is still there to be measured.
window.history.scrollRestoration = 'manual'
window.history.replaceState(current, '')
window.addEventListener('hashchange', noteNavigation)

function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

/** The parts of the address after '#/'. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  return useMemo(() => routeOf(hash), [hash])
}

export function currentBackLink(route: Route): BackLink | null {
  return backLink(route, current.origin)
}

/** Called when a link back is used, so that the screen opens where the user left it. */
export function markReturn(route: Route): void {
  marked = { kind: 'back', address: pathTo(...route) }
}

/** Called when the tab bar is used, which starts afresh. */
export function markTab(name: string): void {
  marked = { kind: 'tab', address: pathTo(name) }
}

/** Long enough for an analysis on a slow phone. */
const MAX_WAIT_MS = 10_000
/** A screen that has kept its size for this long is taken to be complete. */
const SETTLED_MS = 1000
const INPUTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

/**
 * A screen gets its full height only when its results are drawn, so the position is set again until
 * then. It stops as soon as the user does anything. A changed position alone says nothing about the
 * user, because the browser also moves the page when content is added above.
 */
function returnTo(position: number): () => void {
  let settled: ReturnType<typeof setTimeout> | undefined
  const stop = (): void => {
    observer.disconnect()
    clearTimeout(limit)
    clearTimeout(settled)
    INPUTS.forEach((name) => window.removeEventListener(name, stop))
  }
  const apply = (): void => {
    window.scrollTo(0, position)
    clearTimeout(settled)
    settled = setTimeout(() => {
      if (document.querySelector('.loading') === null) stop()
    }, SETTLED_MS)
  }
  const observer = new ResizeObserver(apply)
  const limit = setTimeout(stop, MAX_WAIT_MS)
  observer.observe(document.body)
  INPUTS.forEach((name) => window.addEventListener(name, stop, { passive: true }))
  apply()
  return stop
}

/** Screens with a control that changes the address. Focus must stay on that control. */
const CHANGES_IN_PLACE: readonly ScreenId[] = ['report', 'day']

/** Moves focus and scroll to the new screen, as a full page load would. */
export function useScreenFocus(route: Route): void {
  const id = screenOf(route)
  const screen = CHANGES_IN_PLACE.includes(id) ? id : route.join('/')
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
    const position = isReturn ? places.get(addressOf(window.location.hash))?.position ?? 0 : 0
    if (position > 0) return returnTo(position)
    window.scrollTo(0, 0)
    return undefined
  }, [screen])
}
