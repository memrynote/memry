import { useEffect } from 'react'

import { useActiveTab } from '@/contexts/tabs'
import { createLogger } from '@/lib/logger'
import { onAgentMcpRequest } from './agent-requests'

const log = createLogger('AgentMcpCurrentNote')
const CURRENT_NOTE_CHANNEL = 'agent_mcp:get_current_note'

/** `vault_get_current_note`: the note open in this window's active tab, or null. */
export function useAgentMcpCurrentNoteResponder({
  enabled = true
}: { enabled?: boolean } = {}): void {
  const activeTab = useActiveTab()
  const activeNoteId = activeTab?.type === 'note' ? activeTab.entityId : undefined
  const activeNoteTitle = activeTab?.type === 'note' ? activeTab.title : undefined

  useEffect(() => {
    if (!enabled) return undefined

    return onAgentMcpRequest(CURRENT_NOTE_CHANNEL, async () => {
      if (!activeNoteId) return null

      try {
        const { extractMarkdownFromActiveEditor } =
          await import('@/components/note/content-area/hooks/use-editor-sync')
        const markdown = await extractMarkdownFromActiveEditor(activeNoteId)
        if (markdown === null) return null

        return {
          id: activeNoteId,
          title: activeNoteTitle ?? 'Untitled',
          content_markdown: markdown,
          tags: []
        }
      } catch (error) {
        log.error('Failed to snapshot current note', error)
        return null
      }
    })
  }, [enabled, activeNoteId, activeNoteTitle])
}
