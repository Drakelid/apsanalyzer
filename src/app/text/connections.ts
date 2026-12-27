import type { Check, CheckId } from '../../data/connectors/types'
import type { Connection } from '../../data/db'
import { formatAge } from './format'

export const CHECK_NAMES: Readonly<Record<CheckId, string>> = {
  address: 'Address',
  reachable: 'Site can be reached from this browser',
  version: 'Nightscout version',
  token: 'Access token',
  permissions: 'Permission to read',
  excessPermissions: 'No more rights than needed',
  glucose: 'Glucose data',
  treatments: 'Insulin and carb data',
  loop: 'Loop data',
}

export const RESULT_NAMES: Readonly<Record<Check['result'], string>> = {
  ok: 'OK',
  warning: 'Note',
  failed: 'Failed',
}

/** What to do about a check that did not pass. */
export const CHECK_ADVICE: Readonly<Record<CheckId, string>> = {
  address: 'Enter the full address of your site. It must start with https://.',
  reachable:
    'The browser does not say why. The address may be wrong, the site may be down, you may be offline, or the site may not allow this app to read it. See the steps below.',
  version: 'This app is made for Nightscout 15.0.9 or newer. Older versions may lack data or have known security problems.',
  token: 'If the token was not accepted, copy it again from Admin Tools in Nightscout, including the part before the dash.',
  permissions: 'Give the token the “readable” role in Admin Tools.',
  excessPermissions: 'This token can also change data. Create one with only the “readable” role, and use that instead.',
  glucose: 'No recent glucose was found. Check that your sensor app or AAPS uploads to Nightscout.',
  treatments: 'No recent boluses or carbs were found. Check that upload of treatments is on in AAPS.',
  loop: 'No recent loop data was found. Insulin and glucose reports still work, but some checks need it.',
}

const FAILURES: Readonly<Record<NonNullable<Connection['lastFailure']>, string>> = {
  unreachable: 'The site could not be reached, or it does not allow this app to read it',
  unauthorized: 'The access token was not accepted',
  forbidden: 'The access token does not have permission to read',
  notFound: 'No Nightscout API was found at the address',
  limit: 'The site refused the request',
  server: 'The site reported an error',
  badResponse: 'The site gave an answer the app does not understand',
  storage: 'The data could not be saved in this browser. Storage may be full',
}

/** A failed check carries the kind of failure. Others carry a version or the time of the newest data. */
export function checkDetail({ detail, result }: Check, now: number): string | null {
  if (detail === null) return null
  if (typeof detail === 'number') return `newest ${formatAge(detail, now)}`
  if (result !== 'failed') return detail
  return Object.hasOwn(FAILURES, detail) ? FAILURES[detail as keyof typeof FAILURES] : null
}

export function statusText(connection: Connection, now: number): string {
  if (connection.isDraft) return 'Not tested yet, so nothing is synced'
  if (connection.lastFailure !== null) return FAILURES[connection.lastFailure]
  if (connection.connectorId === 'file') {
    return connection.lastSuccess === null ? 'Nothing imported' : `Imported ${formatAge(connection.lastSuccess, now)}`
  }
  if (connection.isPaused) return 'Paused'
  return connection.lastSuccess === null ? 'Not synced yet' : `Synced ${formatAge(connection.lastSuccess, now)}`
}
