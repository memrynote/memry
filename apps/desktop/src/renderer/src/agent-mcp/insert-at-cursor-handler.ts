import { useEffect } from 'react'

import {
  AgentMcpInsertAtCursorChannel,
  AgentMcpInsertAtCursorRequestSchema,
  type AgentMcpInsertAtCursorRequest,
  type AgentMcpInsertAtCursorResponse
} from '@memry/contracts/agent-mcp-channels'
import { createLogger } from '@/lib/logger'
import { onAgentMcpRequest } from './agent-requests'

const log = createLogger('AgentMcpInsertAtCursor')
const NOT_OPEN: AgentMcpInsertAtCursorResponse = { ok: false, reason: 'not-open' }

type InsertInline = (noteId: string, content: unknown[]) => boolean

/** Turns the request into editor inline content and says whether an editor took it. */
export function applyInsertAtCursor(
  request: AgentMcpInsertAtCursorRequest,
  insert: InsertInline
): AgentMcpInsertAtCursorResponse {
  // Construct the wikiLink node shape directly so MainWindowRoot does not statically
  // import `wiki-link.tsx` -> `@memry/editor-schema` -> `@blocknote/core` at cold boot.
  const content = request.items.map((item) =>
    item.type === 'text'
      ? item.text
      : { type: 'wikiLink', props: { target: item.title, alias: '' } }
  )
  return insert(request.noteId, content) ? { ok: true } : NOT_OPEN
}

/** `vault_insert_at_cursor`: inserts at the cursor of this window's editor of the note. */
export function useAgentMcpInsertAtCursorResponder({
  enabled = true
}: { enabled?: boolean } = {}): void {
  useEffect(() => {
    if (!enabled) return undefined

    return onAgentMcpRequest(AgentMcpInsertAtCursorChannel, async (payload) => {
      const parsed = AgentMcpInsertAtCursorRequestSchema.safeParse(payload)
      if (!parsed.success) {
        log.error('Invalid insert-at-cursor request', parsed.error)
        return NOT_OPEN
      }

      try {
        const { insertInlineContentInActiveEditor } =
          await import('@/components/note/content-area/hooks/use-editor-sync')
        return applyInsertAtCursor(parsed.data, insertInlineContentInActiveEditor)
      } catch (error) {
        log.error('Failed to insert at cursor', error)
        return NOT_OPEN
      }
    })
  }, [enabled])
}
