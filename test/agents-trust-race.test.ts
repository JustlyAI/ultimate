import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { ModelRuntime, ProjectTrustStore } from '@earendil-works/pi-coding-agent'
import { expect, it, vi } from 'vitest'
import { discoverAgents } from '../lib/agents.ts'
import { temp } from './helpers.ts'

const revokeDuringRead = vi.hoisted(() => ({ run: () => {} }))
vi.mock('../lib/families-settings.ts', async (original) => {
  const actual = await original<typeof import('../lib/families-settings.ts')>()
  return {
    ...actual,
    readFamilies: async (...args: Parameters<typeof actual.readFamilies>) => {
      revokeDuringRead.run()
      return actual.readFamilies(...args)
    },
  }
})

it('reports agents discovered across a trust revocation instead of returning families it never authorised', async () => {
  const base = await realpath(await temp('ultimate-agents-race-'))
  const userHome = join(base, 'home')
  const projectRoot = join(base, 'project')
  const ultimateRoot = join(base, 'ultimate')
  await mkdir(join(projectRoot, '.ultimate'), { recursive: true })
  await mkdir(ultimateRoot)
  const trust = new ProjectTrustStore(join(userHome, '.ultimate'))
  trust.set(projectRoot, true)
  revokeDuringRead.run = () => trust.set(projectRoot, false)
  const { errors } = await discoverAgents(
    ultimateRoot,
    projectRoot,
    userHome,
    await ModelRuntime.create(),
  )
  expect(errors.map((error) => error.error)).toEqual([
    "The project's trust decision changed while its agents were read; they are read again at next use",
  ])
})
