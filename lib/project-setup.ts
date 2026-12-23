import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent'
import type { JsonObject } from '@earendil-works/pi-durable'
import { errnoCode, ignoring, isMissing } from './errors.shared.ts'
import { pace } from './timers.shared.ts'

const trustLockStaleMs = 10000

export function projectDiagnostics(projectRoot: string, userHome = homedir()) {
  const { error } = readDecision(projectRoot, userHome)
  return error ? [error] : []
}

export async function projectSettings(
  projectRoot: string,
  userHome: string,
  report: (message: string) => void = () => {},
  trusted = useProjectSetup,
): Promise<JsonObject> {
  if (!trusted(projectRoot, userHome)) return {}
  try {
    const value = JSON.parse(await readFile(join(projectRoot, '.ultimate/settings.json'), 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Project settings must be a JSON object')
    return value
  } catch (error) {
    if (!isMissing(error)) report(String(error))
    return {}
  }
}

export function decisionRoot(projectRoot: string) {
  const root = realpathSync(resolve(projectRoot))
  let link: string
  try {
    link = readFileSync(join(root, '.git'), 'utf8')
  } catch (error) {
    const folderOwnsDecision = isMissing(error) || errnoCode(error) === 'EISDIR'
    if (folderOwnsDecision) return root
    throw error
  }
  const target = /^gitdir: (.+)$/m.exec(link)?.[1]
  if (target === undefined) return root
  const gitdir = resolve(root, target)
  const submoduleOwnsDecision = !existsSync(join(gitdir, 'commondir'))
  if (submoduleOwnsDecision) return root
  const common = resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim())
  return basename(common) === '.git' ? realpathSync(dirname(common)) : root
}

// Pi upstream: @earendil-works/pi-coding-agent@1.11.0 src/core/trust-manager.ts — reads trust.json (path keys, boolean decisions) without ProjectTrustStore, whose getEntry takes the trust-file lock even to read. Drop when Pi reads the trust file without locking.
function trustFile(file: string): Record<string, unknown> {
  let data: unknown
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`Failed to read trust store ${file}: ${String(error)}`, { cause: error })
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(`Invalid trust store ${file}: expected an object`)
  }
  for (const [key, value] of Object.entries(data)) {
    if (value !== true && value !== false && value !== null) {
      throw new Error(
        `Invalid trust store ${file}: value for ${JSON.stringify(key)} must be true, false, or null`,
      )
    }
  }
  return data as Record<string, unknown>
}

export function readDecision(projectRoot: string, userHome = homedir()) {
  try {
    const root = decisionRoot(projectRoot)
    const file = join(userHome, '.ultimate/trust.json')
    const decision = existsSync(file) ? trustFile(file)[root] : null
    return { decision: typeof decision === 'boolean' ? decision : null }
  } catch (error) {
    return { decision: null, error: String(error) }
  }
}

export async function settleTrustLock(userHome: string) {
  const lock = join(userHome, '.ultimate/trust.json.lock')
  const giveUp = performance.now() + trustLockStaleMs + 2000
  while (performance.now() < giveUp) {
    const held = await stat(lock).then(
      (info) => Date.now() - info.mtimeMs < trustLockStaleMs,
      ignoring(isMissing),
    )
    if (!held) return
    await pace(250)
  }
}

export function projectTrusted(projectRoot: string, userHome = homedir()) {
  const lock = join(userHome, '.ultimate/trust.json.lock')
  try {
    const root = decisionRoot(projectRoot)
    const entry = new ProjectTrustStore(join(userHome, '.ultimate')).getEntry(root)
    return entry?.path === root && entry.decision === true
  } catch (error) {
    if (errnoCode(error) !== 'ELOCKED') return false
    throw new Error(
      `The project's trust decision stays unreadable: ${lock} is held (${String(error)}), so its extensions cannot be chosen. Start again once the Ultimate or Pi holding it finishes; a lock left by a dead process goes stale after ${trustLockStaleMs / 1000} s.`,
      { cause: error },
    )
  }
}

export function projectDecision(projectRoot: string, userHome = homedir()) {
  return readDecision(projectRoot, userHome).decision
}

export function projectName(projectRoot: string, settings: JsonObject) {
  const name = typeof settings.name === 'string' ? settings.name.trim() : ''
  return name || basename(projectRoot)
}

export function useProjectSetup(projectRoot: string, userHome?: string) {
  return projectDecision(projectRoot, userHome) === true
}

export async function projectSetup(projectRoot: string, userHome?: string) {
  const root = join(projectRoot, '.ultimate')
  const config = ['extensions', 'agents', 'skills', 'settings.json'].some((name) =>
    existsSync(join(root, name)),
  )
  const readme = await readFile(join(root, 'README.md'), 'utf8').then(
    (text) =>
      Array.from(text)
        .slice(0, 16 * 1024)
        .join(''),
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    },
  )
  return { config, decision: projectDecision(projectRoot, userHome), ...(readme ? { readme } : {}) }
}
