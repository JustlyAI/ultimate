import type { EntryRecord } from '@earendil-works/pi-durable'
import { flush } from 'solid-js'
import type { Component } from 'solid-js'
import { expect, it } from 'vitest'
import { parseConversationId } from '../../../../lib/ids.shared.ts'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'
import type { SolidEntryProps } from '../../../../web/src/sdk/types.ts'
import messages from '../../web.solid.tsx'

const Assistant = messages.entries?.['pi.assistant'] as Component<SolidEntryProps>

const reply = (content: unknown[]) =>
  ({
    id: 5,
    conversationId: parseConversationId(9),
    kind: 'pi.assistant',
    model: [{ role: 'assistant', stopReason: 'stop', content }],
  }) as unknown as EntryRecord

it('notes a final response that ended without any text', () => {
  const silent = renderSolid(() => (
    <Assistant core="core" entry={reply([{ type: 'thinking', thinking: 'done' }])} />
  ))
  const answered = renderSolid(() => (
    <Assistant core="core" entry={reply([{ type: 'text', text: 'Done.' }])} />
  ))
  flush()
  expect(silent.querySelector('[data-no-answer]')?.textContent).toContain('ended without an answer')
  expect(silent.textContent).toContain('core')
  expect(answered.querySelector('[data-no-answer]')).toBeNull()
})
