/**
 * Runs requests that differ at the same time, but equal ones after each other. However often an
 * equal request arrives while one is running, it runs only once more, and then sees the newest data.
 */
export function createQueue<Q, A>(run: (request: Q) => Promise<A>): (key: string, request: Q) => Promise<A> {
  const running = new Map<string, Promise<A>>()
  const queued = new Map<string, Promise<A>>()

  const start = (key: string, request: Q): Promise<A> => {
    const job = run(request)
    running.set(key, job)
    const end = (): void => void running.delete(key)
    job.then(end, end)
    return job
  }

  return (key, request) => {
    const ahead = running.get(key)
    if (ahead === undefined) return start(key, request)
    const known = queued.get(key)
    if (known !== undefined) return known
    const startNext = (): Promise<A> => {
      queued.delete(key)
      return start(key, request)
    }
    const next = ahead.then(startNext, startNext)
    queued.set(key, next)
    return next
  }
}
