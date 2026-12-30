import type { EntryRecord } from '@earendil-works/pi-durable'
import { MessageSquareOff } from '@lucide/solid'
import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'

export function NoAnswer(props: { entry: EntryRecord; core: JSX.Element }) {
  const silent = () => {
    const message = props.entry.model?.[0]
    return (
      message?.role === 'assistant' &&
      message.stopReason === 'stop' &&
      !message.content.some(
        (block) => block.type === 'toolCall' || (block.type === 'text' && block.text.trim()),
      )
    )
  }
  return (
    <Show fallback={props.core} when={silent()}>
      <div class="flex min-w-0 flex-col gap-3">
        {props.core}
        <div
          class="flex items-center gap-1.5 font-mono text-[0.6875rem] text-muted-foreground"
          data-no-answer
        >
          <MessageSquareOff aria-hidden="true" class="size-3.5" /> ended without an answer
        </div>
      </div>
    </Show>
  )
}
