import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'

import { commands, events, type Value } from '../../../generated/bindings'
import { createLogger } from '@/lib/logger'
import { subscribeToEvent } from '@/services/tauri-event'

const log = createLogger('AgentMcpRequests')

/**
 * Answers the agent's requests to this window on `channel`: Electron's `onMainInvoke` filtered
 * by channel plus `respondToMainInvoke`. Main sends `AgentMcpRequestedEvent` to the asked window
 * only (listened on this webview), the page fetches the payload, and main takes the answer from
 * the window it asked only. A request this page never answers ends at main's deadline.
 */
export function onAgentMcpRequest(
  channel: string,
  answer: (payload: Value | null) => Promise<Value>
): () => void {
  return subscribeToEvent(
    events.agentMcpRequestedEvent(getCurrentWebviewWindow()),
    ({ requestId, channel: asked }) => {
      if (asked !== channel) return
      void (async () => {
        const payload = await commands.agentMcpGetRequest(requestId)
        await commands.agentMcpRespond(requestId, await answer(payload))
      })().catch((error: unknown) => log.error(`Failed to answer ${channel}`, error))
    }
  )
}
