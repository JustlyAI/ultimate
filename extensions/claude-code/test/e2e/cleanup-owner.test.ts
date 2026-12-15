import { afterEach, expect, it, vi } from 'vitest'
import { spawnCommand } from '@earendil-works/pi-claude-code/src/claude-cli.ts'
import type { ExtensionHost } from '../../../../server/extensions.ts'
import { createTestExtensionHost, openers, until } from '../../../../test/helpers.ts'
import claudeCode from '../../server.ts'

const notice = 'Claude Code cleanup could not be confirmed; processes may still be running.'

afterEach(() => vi.unstubAllEnvs())

function loader() {
  const resources = new Map<string, unknown>()
  return (opened: boolean) => {
    const lifecycle = openers()
    const notices = vi.fn<ExtensionHost['notice']>()
    const host = createTestExtensionHost({
      resource: (key: string, create: () => unknown) => {
        if (!resources.has(key)) resources.set(key, create())
        return resources.get(key)
      },
      onOpen: lifecycle.onOpen,
      onClose: () => {},
      notice: notices,
      want: () => undefined,
      modelRuntime: {
        registerNativeProvider: () => {},
        unregisterProvider: () => {},
      },
    })
    claudeCode(host)
    return { notices, open: () => (opened ? lifecycle.open() : undefined), close: lifecycle.close }
  }
}

async function refusedKill(child: ReturnType<typeof spawnCommand>, logged: () => number) {
  const before = logged()
  child.kill(999)
  await until(() => logged() > before)
}

it('reaches the facet that is published and open: kept through a rejected reload, switched by an accepted one, only logged after disable', async () => {
  vi.stubEnv('PI_CLAUDE_CODE_COMMAND', '/nonexistent/claude')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const uncaught: unknown[] = []
  const record = (error: unknown) => uncaught.push(error)
  process.on('uncaughtException', record)
  const load = loader()
  const first = load(true)
  await first.open()
  const child = spawnCommand('sleep', ['30'], { stdio: 'ignore' })
  try {
    await new Promise((started) => child.once('spawn', started))

    const rejected = load(false)
    await refusedKill(child, () => warn.mock.calls.length)
    expect(first.notices).toHaveBeenCalledWith(notice)
    expect(rejected.notices).not.toHaveBeenCalled()

    const accepted = load(true)
    await accepted.open()
    await first.close()
    first.notices.mockClear()
    await refusedKill(child, () => warn.mock.calls.length)
    expect(accepted.notices).toHaveBeenCalledWith(notice)
    expect(first.notices).not.toHaveBeenCalled()

    await accepted.close()
    accepted.notices.mockClear()
    await refusedKill(child, () => warn.mock.calls.length)
    expect(accepted.notices).not.toHaveBeenCalled()
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('claude-code: cleanup failed'))
    expect(uncaught).toEqual([])
  } finally {
    process.off('uncaughtException', record)
    child.kill('SIGKILL')
    await new Promise((closed) => child.once('close', closed))
    warn.mockRestore()
  }
})
