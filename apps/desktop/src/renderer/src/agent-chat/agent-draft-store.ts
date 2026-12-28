import type { JSONContent } from '@tiptap/core'

import type { AgentPromptValue } from './agent-prompt-editor'
import type { ComposerFile } from './composer-files'

export interface AgentComposerDraft {
  doc: JSONContent | null
  value: AgentPromptValue
  files: ComposerFile[]
}

export type AgentDraftListener = (draft: AgentComposerDraft | null) => void

export interface AgentDraftStore {
  get: (conversationId: string | null) => AgentComposerDraft | null
  set: (conversationId: string | null, draft: AgentComposerDraft | null, source?: symbol) => void
  move: (
    fromConversationId: string | null,
    toConversationId: string | null,
    source?: symbol
  ) => void
  clear: (conversationId: string | null, source?: symbol) => void
  subscribe: (
    conversationId: string | null,
    listener: AgentDraftListener,
    source?: symbol
  ) => () => void
}

interface ListenerEntry {
  listener: AgentDraftListener
  source?: symbol
}

const NEW_CONVERSATION_DRAFT_KEY = 'new'

export function draftKeyFor(conversationId: string | null): string {
  return conversationId === null ? NEW_CONVERSATION_DRAFT_KEY : `conv:${conversationId}`
}

export function isAgentDraftEmpty(
  value: AgentPromptValue,
  files: readonly ComposerFile[]
): boolean {
  return value.text.length === 0 && value.attachments.length === 0 && files.length === 0
}

/**
 * Per-vault in-memory store for unsent Agent Chat composer drafts.
 * Owned by `AgentProvider` (one per vault workspace), so drafts survive tab,
 * sidebar, and view switches without triggering provider-wide re-renders or
 * leaking across conversations or vaults.
 */
export function createAgentDraftStore(): AgentDraftStore {
  const drafts = new Map<string, AgentComposerDraft>()
  const listenersByKey = new Map<string, Set<ListenerEntry>>()

  const notify = (key: string, draft: AgentComposerDraft | null, source?: symbol): void => {
    const listeners = listenersByKey.get(key)
    if (!listeners) return
    for (const entry of listeners) {
      if (source !== undefined && entry.source === source) continue
      entry.listener(draft)
    }
  }

  const get = (conversationId: string | null): AgentComposerDraft | null =>
    drafts.get(draftKeyFor(conversationId)) ?? null

  const set = (
    conversationId: string | null,
    draft: AgentComposerDraft | null,
    source?: symbol
  ): void => {
    const key = draftKeyFor(conversationId)
    if (draft === null || isAgentDraftEmpty(draft.value, draft.files)) {
      if (drafts.delete(key)) {
        notify(key, null, source)
      }
      return
    }
    drafts.set(key, draft)
    notify(key, draft, source)
  }

  const move = (
    fromConversationId: string | null,
    toConversationId: string | null,
    source?: symbol
  ): void => {
    const fromKey = draftKeyFor(fromConversationId)
    const toKey = draftKeyFor(toConversationId)
    if (fromKey === toKey) return
    const existing = drafts.get(fromKey)
    if (!existing) return
    drafts.delete(fromKey)
    notify(fromKey, null, source)
    drafts.set(toKey, existing)
    notify(toKey, existing, source)
  }

  const clear = (conversationId: string | null, source?: symbol): void => {
    set(conversationId, null, source)
  }

  const subscribe = (
    conversationId: string | null,
    listener: AgentDraftListener,
    source?: symbol
  ): (() => void) => {
    const key = draftKeyFor(conversationId)
    let listeners = listenersByKey.get(key)
    if (!listeners) {
      listeners = new Set()
      listenersByKey.set(key, listeners)
    }
    const entry: ListenerEntry = { listener, source }
    listeners.add(entry)
    return () => {
      const current = listenersByKey.get(key)
      if (!current) return
      current.delete(entry)
      if (current.size === 0) listenersByKey.delete(key)
    }
  }

  return { get, set, move, clear, subscribe }
}
