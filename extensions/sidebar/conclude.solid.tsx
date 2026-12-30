import type { ConversationId } from '@earendil-works/pi-durable'
import { createSignal, Show } from 'solid-js'
import { Button } from '@/components/ui/button.solid.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog.solid.tsx'
import { api, errorMessage, notify, plural, useSystem, writerNow } from '@/sdk/solid'
import type { KeptWork } from '../conversations/types.ts'
import { PendingAction } from '../workspaces/refs.ts'

type Who = ReturnType<typeof writerNow>
type Warning = { id: ConversationId; running?: boolean; work?: KeptWork[]; failure?: string }

export function useConclude(conclude: (id: ConversationId, who: Who) => Promise<void>) {
  const system = useSystem()
  const [warning, setWarning] = createSignal<Warning>()
  const [error, setError] = createSignal<string>()
  const ask = async (id: ConversationId, running: boolean) => {
    const who = writerNow()
    setError(undefined)
    let work: KeptWork[] = []
    if (system()?.extensions.some((ext) => ext.name === 'workspaces' && ext.enabled)) {
      try {
        work = await api.action(PendingAction, { ids: [id] })
      } catch (failure) {
        setWarning({ id, running, failure: errorMessage(failure) })
        throw failure
      }
    }
    if (running || work.length) {
      setWarning({ id, running, work })
      return
    }
    await conclude(id, who)
  }
  const confirm = async (id: ConversationId) => {
    try {
      await conclude(id, writerNow())
      setWarning(undefined)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return {
    request: (id: ConversationId, options: { running?: boolean } = {}) =>
      ask(id, options.running ?? false).catch((failure: unknown) =>
        notify({ level: 'error', message: errorMessage(failure) }),
      ),
    Dialog: () => (
      <ConcludeDialog
        warning={warning()}
        error={error()}
        cancel={() => setWarning(undefined)}
        confirm={confirm}
      />
    ),
  }
}

function ConcludeDialog(props: {
  warning?: Warning
  error?: string
  cancel: () => void
  confirm: (id: ConversationId) => Promise<void>
}) {
  const description = () => {
    const warning = props.warning
    if (!warning) return ''
    if (warning.failure)
      return `Couldn't check #${warning.id}'s checkout: ${warning.failure}. Conclude anyway?`
    const running = warning.running ? `#${warning.id} is still answering; concluding stops it.` : ''
    const details = warning.work
      ?.map((item) => {
        const parts = [
          item.uncommitted > 0 && plural(item.uncommitted, 'uncommitted file'),
          item.unlanded > 0 && plural(item.unlanded, 'unlanded commit'),
        ].filter(Boolean)
        return `#${item.id}${item.id !== warning.id ? ', a subagent,' : ''} has ${parts.join(' and ')}.`
      })
      .join(' ')
    const kept = details
      ? `${details} Its checkout is kept until that work lands or is discarded.`
      : ''
    return [running, kept].filter(Boolean).join(' ')
  }
  return (
    <Dialog
      open={!!props.warning}
      onOpenChange={(open) => {
        if (!open) props.cancel()
      }}
    >
      <DialogContent class="gap-0 overflow-hidden p-0 sm:max-w-md" showCloseButton={false}>
        <div class="px-5 pt-5 pb-4">
          <DialogTitle class="text-[0.875rem] font-medium">
            Conclude #{props.warning?.id}?
          </DialogTitle>
          <DialogDescription class="mt-2 text-[0.8125rem] leading-relaxed break-words">
            {description()}
          </DialogDescription>
          <Show when={props.error}>
            {(error) => (
              <p class="mt-3 font-mono text-[0.75rem] break-words text-error">{error()}</p>
            )}
          </Show>
        </div>
        <div class="flex justify-end gap-2 border-t border-border/70 bg-sidebar px-5 py-3">
          <Button onClick={props.cancel} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            class="group/conclude"
            size="sm"
            onClick={() => props.warning && props.confirm(props.warning.id)}
          >
            <span class="group-data-pending/conclude:hidden">Conclude</span>
            <span class="hidden group-data-pending/conclude:inline">Concluding…</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
