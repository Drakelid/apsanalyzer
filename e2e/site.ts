import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize, sep } from 'node:path'

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}
const WORKER = '/sw.js'

export interface Site {
  readonly address: string
  /** From now on, the site has a newer version of the app. */
  readonly publish: () => void
  /** How often the browser has asked for the file that shows whether there is a new version. */
  readonly versionChecks: () => number
  readonly close: () => Promise<void>
}

/** Serves a build from an address of its own, so that a new version does not disturb other tests. */
export async function serveBuild(folder: string): Promise<Site> {
  let version = 1
  let checks = 0
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    if (path === WORKER) checks++
    const file = normalize(join(folder, path === '/' ? 'index.html' : path))
    if (!file.startsWith(folder + sep)) {
      response.writeHead(404).end()
      return
    }
    readFile(file).then(
      (body) => {
        response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain', 'cache-control': 'no-cache' })
        response.end(path === WORKER ? `${body.toString()}\n// version ${version}` : body)
      },
      () => response.writeHead(404).end(),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  return {
    address: `http://localhost:${(server.address() as AddressInfo).port}`,
    publish: () => { version++ },
    versionChecks: () => checks,
    close: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
