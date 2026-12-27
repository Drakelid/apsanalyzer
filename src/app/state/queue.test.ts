import { describe, expect, test } from 'vitest'
import { createQueue } from './queue'

interface Job {
  readonly name: string
  readonly finish: (value: string) => void
  readonly fail: () => void
}

function setUp(): { readonly jobs: Job[]; readonly ask: (name: string) => Promise<string> } {
  const jobs: Job[] = []
  const ask = createQueue((name: string) =>
    new Promise<string>((resolve, reject) => {
      jobs.push({ name, finish: resolve, fail: () => reject(new Error('stopped')) })
    }),
  )
  return { jobs, ask: (name) => ask(name, name) }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('queue', () => {
  test('starts different requests at once', () => {
    const { jobs, ask } = setUp()
    void ask('a')
    void ask('b')
    expect(jobs.map((j) => j.name)).toEqual(['a', 'b'])
  })

  test('runs an equal request once more afterwards, however often it was asked for', async () => {
    const { jobs, ask } = setUp()
    const first = ask('a')
    const others = [ask('a'), ask('a'), ask('a')]
    await settle()
    expect(jobs).toHaveLength(1)
    jobs[0]!.finish('old')
    expect(await first).toBe('old')
    await settle()
    expect(jobs).toHaveLength(2)
    jobs[1]!.finish('new')
    expect(await Promise.all(others)).toEqual(['new', 'new', 'new'])
    void ask('a')
    expect(jobs).toHaveLength(3)
  })

  test('goes on after a failure', async () => {
    const { jobs, ask } = setUp()
    const first = ask('a').catch(() => 'failed')
    const second = ask('a')
    jobs[0]!.fail()
    expect(await first).toBe('failed')
    await settle()
    jobs[1]!.finish('new')
    expect(await second).toBe('new')
  })
})
