/**
 * T1Pal does not let browsers read its sites from other addresses, and offers no setting for it. The
 * web server that hosts this app can therefore pass such requests on. See deploy/Caddyfile, which
 * allows the same domain, only reading, and stores nothing.
 */
const RELAYED_DOMAIN = '.t1pal.com'

/** Whether data from this site passes through the server that hosts the app. */
export function isRelayed(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(RELAYED_DOMAIN)
  } catch {
    return false
  }
}

/** Where to read a site. `appAddress` is the address of this app, or null outside a browser. */
export function readAddress(url: string, appAddress: string | null): string {
  if (appAddress === null || !isRelayed(url)) return url
  return new URL(`relay/${new URL(url).hostname}`, appAddress).href
}
