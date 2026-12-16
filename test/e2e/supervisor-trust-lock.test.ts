import { join, resolve } from 'node:path'
import { mkdirSync, utimesSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent'
import { describe, expect, it } from 'vitest'
import { alive } from '../../lib/lock.ts'
import { every } from '../../lib/timers.shared.ts'
import { until, post, prepareFauxServer, temp } from '../helpers.ts'
import { context } from '../../server/harness.ts'
import { fixture, attach, transcript } from './supervisor-helpers.ts'

type Stream = Awaited<ReturnType<typeof attach>>
const projectExtensions = (stream: Stream) =>
  stream
    .system()
    .extensions.filter((extension) => extension.source === 'project' && extension.enabled)
    .map((extension) => extension.name)

async function killMidTurn(stream: Stream, url: string, lock?: string) {
  await post(url, '/api/conversations/1/submit', { text: 'demo' })
  await until(() => transcript(stream.view()).includes('starting'))
  const pid = stream.system().process.pid
  if (lock) mkdirSync(lock, { recursive: true })
  process.kill(pid, 'SIGKILL')
  await until(() => !alive(pid))
  if (lock) mkdirSync(lock, { recursive: true })
}

describe('supervisor recovery with the trust store locked', () => {
  it('waits out a lock its killed core left and comes back with the trusted project extensions', async () => {
    const running = await fixture()
    const stream = await attach(running.url)
    const trusted = projectExtensions(stream)
    expect(trusted.length).toBeGreaterThan(0)
    await killMidTurn(stream, running.url, join(running.home, '.ultimate/trust.json.lock'))
    await until(
      () =>
        stream.system().process.generation > 1 && transcript(stream.view()).includes('## Complete'),
    )
    expect(projectExtensions(stream)).toEqual(trusted)
  }, 60000)

  it('fails startup loudly while a live holder keeps the lock, then recovers once it lets go', async () => {
    const running = await fixture()
    const stream = await attach(running.url)
    const trusted = projectExtensions(stream)
    const lock = join(running.home, '.ultimate/trust.json.lock')
    await killMidTurn(stream, running.url, lock)
    const stopHolding = every(500, () => utimesSync(lock, new Date(), new Date()))
    try {
      await until(() => running.output().includes('trust decision stays unreadable'))
      expect(running.output().match(/supervisor: ready/g)).toHaveLength(1)
    } finally {
      stopHolding()
    }
    await rm(lock, { recursive: true })
    await until(
      () =>
        stream.system().process.generation > 1 && transcript(stream.view()).includes('## Complete'),
    )
    expect(projectExtensions(stream)).toEqual(trusted)
  }, 60000)

  it('still boots an untrusted project without its extensions and recovers its turn', async () => {
    const running = await fixture(async (root) => {
      new ProjectTrustStore(join(root, '..', '.ultimate')).set(root, false)
    })
    const stream = await attach(running.url)
    expect(projectExtensions(stream)).toEqual([])
    await killMidTurn(stream, running.url)
    await until(
      () =>
        stream.system().process.generation > 1 && transcript(stream.view()).includes('## Complete'),
    )
    expect(projectExtensions(stream)).toEqual([])
    expect(running.output()).not.toContain('trust decision stays unreadable')
  }, 60000)
})

describe('startup with the trust store locked after extension discovery', () => {
  it('refuses to open rather than save fallback settings, and keeps the saved ones across restarts', async () => {
    const userHome = await temp('ultimate-trust-lock-open-')
    const projectRoot = join(userHome, 'project')
    const home = join(userHome, 'state')
    await mkdir(join(projectRoot, '.ultimate'), { recursive: true })
    await writeFile(
      join(projectRoot, '.ultimate/settings.json'),
      JSON.stringify({
        name: 'Saved Name',
        modelFamilies: { families: { default: { thinking: 'low' } } },
      }),
    )
    const lock = join(userHome, '.ultimate/trust.json.lock')
    const options = { ultimateRoot: resolve('.'), projectRoot, userHome, home }
    const savedName = async () =>
      JSON.parse(await readFile(join(home, 'project.json'), 'utf8')).name as string
    const goWhileLocked = async (prepared: Awaited<ReturnType<typeof prepareFauxServer>>) => {
      mkdirSync(lock)
      const stopHolding = every(500, () => utimesSync(lock, new Date(), new Date()))
      try {
        await expect(prepared.go()).rejects.toThrow('trust decision stays unreadable')
      } finally {
        stopHolding()
        await rm(lock, { recursive: true })
      }
    }
    const first = await prepareFauxServer(options)
    try {
      await goWhileLocked(first)
      await expect(readFile(join(home, 'project.json'))).rejects.toThrow('ENOENT')
      const opened = await first.go()
      expect(await savedName()).toBe('Saved Name')
      expect((await opened.root.agent(context)).thinkingLevel).toBe('low')
    } finally {
      await first.vite.watcher.close()
      await first.close()
    }
    const second = await prepareFauxServer(options)
    try {
      await goWhileLocked(second)
      expect(await savedName()).toBe('Saved Name')
      const opened = await second.go()
      expect(await savedName()).toBe('Saved Name')
      expect((await opened.root.agent(context)).thinkingLevel).toBe('low')
    } finally {
      await second.vite.watcher.close()
      await second.close()
    }
  }, 60000)
})
