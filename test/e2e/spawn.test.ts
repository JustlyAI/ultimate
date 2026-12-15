import { execFileSync, fork, spawn as nodeSpawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ignoring, isMissing } from '../../lib/errors.shared.ts'
import { exec } from '../../lib/exec.ts'
import { spawn, spawnOwningKillFailures } from '../../lib/spawn.ts'
import { SPAWN_PROTOCOL } from '../../lib/spawn-helper.ts'
import { CAPABILITIES } from '../../server/system.ts'
import { fauxServer, temp, until } from '../helpers.ts'

const parentOf = async (pid: number) =>
  Number((await exec('ps', ['-o', 'ppid=', '-p', String(pid)])).stdout.trim())

const grandchildren = new Set<number>()
afterEach(() => {
  for (const pid of grandchildren) {
    if (running(pid)) process.kill(pid, 'SIGKILL')
  }
  grandchildren.clear()
})

function running(pid: number) {
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
    return !state.trim().startsWith('Z')
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false
    throw error
  }
}

async function startsGrandchild() {
  const pidFile = join(await temp(), 'grandchild')
  const script = `sleep 60 & echo $! > "$0"; wait`
  const recorded = async () => {
    await until(
      async () =>
        (await readFile(pidFile, 'utf8').catch(ignoring(isMissing)))?.endsWith('\n') ?? false,
    )
    const pid = Number((await readFile(pidFile, 'utf8')).trim())
    grandchildren.add(pid)
    return pid
  }
  return { args: ['-c', script, pidFile], recorded }
}

const gone = (pid: number) => until(() => !running(pid))

it('an aborted exec stops the whole process group, grandchildren included', async () => {
  const { args, recorded } = await startsGrandchild()
  const abort = new AbortController()
  const run = exec('sh', args, { signal: abort.signal })
  const grandchild = await recorded()
  abort.abort()
  await expect(run).rejects.toMatchObject({ name: 'AbortError' })
  await gone(grandchild)
})

it('an exec past its timeout stops the whole process group, grandchildren included', async () => {
  const { args, recorded } = await startsGrandchild()
  const run = exec('sh', args, { timeout: 2000 })
  const grandchild = await recorded()
  await expect(run).rejects.toMatchObject({ killed: true, signal: 'SIGTERM' })
  await gone(grandchild)
})

it.each([
  ['is killed', (pid: number) => process.kill(pid, 'SIGKILL')],
  ['gets Ctrl+C with its whole process group', (pid: number) => process.kill(-pid, 'SIGINT')],
])('a host that %s takes the children it started through the helper with it', async (_, stop) => {
  const { args, recorded } = await startsGrandchild()
  const spawnModule = new URL('../../lib/spawn.ts', import.meta.url).href
  const host = nodeSpawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { execFile } = await import(${JSON.stringify(spawnModule)}); await execFile('sh', ${JSON.stringify(args)})`,
    ],
    { stdio: 'inherit', detached: true },
  )
  const grandchild = await recorded()
  expect(running(grandchild)).toBe(true)
  stop(host.pid!)
  await gone(grandchild)
})

it('starts processes from the helper, not from this process', async () => {
  const child = spawn('sh', ['-c', 'read line; echo "got $line"; echo oops >&2; exit 3'])
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text))
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text))
  await new Promise((resolve) => child.once('spawn', resolve))
  const helper = await parentOf(child.pid!)
  expect(helper).not.toBe(process.pid)
  expect(await parentOf(helper)).toBe(process.pid)
  child.stdin.end('hello\n')
  const [code] = await new Promise<unknown[]>((resolve) =>
    child.once('close', (...args) => resolve(args)),
  )
  expect({ code, stdout, stderr, exitCode: child.exitCode }).toEqual({
    code: 3,
    stdout: 'got hello\n',
    stderr: 'oops\n',
    exitCode: 3,
  })
})

it.each(['echo 123456', 'echo 123456; sleep 5'])(
  'preserves the maxBuffer failure when stopping a child: %s',
  async (script) => {
    await expect(exec('sh', ['-c', script], { maxBuffer: 4 })).rejects.toMatchObject({
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      stdout: '1234',
    })
  },
)

it('rejects like execFile: exit code, output and a timeout that kills', async () => {
  await expect(exec('sh', ['-c', 'echo out; echo err >&2; exit 2'])).rejects.toMatchObject({
    code: 2,
    stdout: 'out\n',
    stderr: 'err\n',
  })
  await expect(exec('ultimate-no-such-program')).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(exec('sleep', ['5'], { timeout: 50 })).rejects.toMatchObject({ killed: true })
  expect(await exec('sh', ['-c', 'printf "%s" "$0"', 'a b'])).toEqual({ stdout: 'a b', stderr: '' })
})

it('hands a refused kill to the spawn owner once, after its caller stopped listening, and keeps child errors with the caller', async () => {
  const failures: Error[] = []
  const owned = spawnOwningKillFailures((error) => failures.push(error))
  const child = owned('sleep', ['30'], { stdio: 'ignore' })
  const errors: unknown[] = []
  await new Promise((resolve) => child.once('spawn', resolve))
  expect(child.kill(999)).toBe(true)
  await until(() => failures.length > 0)
  expect(failures.map((error) => (error as NodeJS.ErrnoException).code)).toEqual(['EINVAL'])
  child.on('error', (error) => errors.push(error))
  child.kill('SIGKILL')
  await new Promise((resolve) => child.once('close', resolve))
  expect({ errors, failures: failures.length }).toEqual({ errors: [], failures: 1 })

  const missing = owned('ultimate-no-such-program', [], { stdio: 'ignore' })
  const error = await new Promise<NodeJS.ErrnoException>((resolve) =>
    missing.once('error', resolve),
  )
  expect({ code: error.code, failures: failures.length }).toEqual({ code: 'ENOENT', failures: 1 })
})

it('keeps a refused kill on the child for a plain spawn', async () => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' })
  await new Promise((resolve) => child.once('spawn', resolve))
  const failed = new Promise<NodeJS.ErrnoException>((resolve) => child.once('error', resolve))
  child.kill(999)
  expect((await failed).code).toBe('EINVAL')
  child.kill('SIGKILL')
  await new Promise((resolve) => child.once('close', resolve))
})

it('answers the loaded-build probe from the helper running at that moment, never a cached or compiled protocol', async () => {
  const shared = (
    globalThis as Record<
      symbol,
      { process?: ChildProcess; handlers: Map<number, (reply: unknown) => void> }
    >
  )[Symbol.for('ultimate.spawn-helper')]
  const directory = await temp('spawn-protocol-')
  const helpers: ChildProcess[] = []
  const helper = async (answer: string) => {
    const file = join(directory, `helper-${helpers.length}.mjs`)
    await writeFile(file, `process.on('message', (request) => { ${answer} })\n`)
    const child = fork(file, [], { execArgv: [], serialization: 'advanced' })
    helpers.push(child)
    await new Promise((resolve) => child.once('spawn', resolve))
    child.on('message', (reply) => shared.handlers.get((reply as { id: number }).id)?.(reply))
    return child
  }
  const home = await temp()
  const projectRoot = join(home, 'project')
  await mkdir(projectRoot)
  const server = await fauxServer({
    ultimateRoot: process.cwd(),
    projectRoot,
    userHome: home,
    home: join(home, 'state'),
  })
  const own = shared.process
  const probe = async () => (await fetch(`${server.url}/api/system/loaded-build`)).json()
  try {
    const real = await probe()
    expect(real.capabilities).toEqual({ ...CAPABILITIES, spawnProtocol: SPAWN_PROTOCOL })
    expect(real.helperPid).toBe(own?.pid)
    expect(real.process).toMatchObject({ pid: process.pid, sandboxed: false })
    expect(Date.parse(real.process.coreStartedAt)).toBeLessThanOrEqual(Date.now())
    shared.process = await helper(
      "process.send({ id: request.id, event: 'version', protocol: 99 })",
    )
    const replaced = await probe()
    expect({ protocol: replaced.capabilities.spawnProtocol, pid: replaced.helperPid }).toEqual({
      protocol: 99,
      pid: shared.process.pid,
    })
    shared.process = await helper('')
    const silent = await probe()
    expect(silent.capabilities.spawnProtocol).toBe(null)
    expect((await (await fetch(`${server.url}/api/system`)).json()).capabilities).toEqual(
      CAPABILITIES,
    )
  } finally {
    shared.process = own
    for (const child of helpers) child.kill('SIGKILL')
    await server.close()
  }
})
