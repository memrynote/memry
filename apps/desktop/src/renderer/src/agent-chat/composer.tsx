import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'

import type { AgentAccessMode, AttachmentInput } from '@memry/contracts/ipc-agent'
import { AGENT_BACKEND_CAPABILITIES, effectiveTurnPermissions } from '@memry/contracts/ipc-agent'
import { useT } from '@memry/i18n/renderer'

import { Button } from '@/components/ui/button'
import { useActiveTab } from '@/contexts/tabs'
import { useSettingsModal } from '@/contexts/settings-modal-context'
import { ArrowUp, Square } from '@/lib/icons'
import { commands } from '../../../generated/bindings'
import { ConnectedToolsTray } from './connected-tools-tray'
import { ComposerAddMenu } from './composer-add-menu'
import { ComposerChips } from './composer-chips'
import { ComposerModelPicker } from './composer-model-picker'
import { VoiceDictationButton } from './voice-dictation-button'
import { ComposerFileRefusal, useComposerFiles } from './composer-files'
import { appendMemryFileBlocks } from './memry-file-block'
import {
  AgentPromptEditor,
  type AgentPromptEditorHandle,
  type AgentPromptValue
} from './agent-prompt-editor'
import { useAgentOptional } from './agent-context'
import { isConversationBusy } from './agent-context.reducer'
import type { MentionAttachment } from './mention-icons'
import { QueuedTurns } from './queued-turns'
import { RefPicker } from './ref-picker'
import { dedupeAttachments } from './composer-models'
import { isModelRejectedError } from './model-errors'
import { useComposerModel } from './use-composer-model'

export interface ComposerHandle {
  /** Sends `text` as a new turn with the current settings, leaving the draft alone. */
  send: (text: string) => Promise<void>
}

interface ComposerProps {
  conversationId: string | null
  sourceWindowId: string | null
  ref?: Ref<ComposerHandle>
}

const DEFAULT_ACCESS_MODE: AgentAccessMode = 'vault_only'

export function Composer({
  conversationId,
  sourceWindowId,
  ref
}: ComposerProps): React.JSX.Element {
  const { t } = useT('common')
  const agent = useAgentOptional()
  const activeTab = useActiveTab()
  const { open: openSettings } = useSettingsModal()
  const model = useComposerModel(conversationId)
  const promptEditorRef = useRef<AgentPromptEditorHandle>(null)
  const composerBoxRef = useRef<HTMLDivElement>(null)
  const [promptValue, setPromptValue] = useState<AgentPromptValue>({
    text: '',
    attachments: [],
    formatRanges: []
  })
  const [currentNoteAttachment, setCurrentNoteAttachment] = useState<AttachmentInput | null>(null)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerItems, setPickerItems] = useState<MentionAttachment[]>([])
  const [selectedPickerIndex, setSelectedPickerIndex] = useState(-1)
  const [submitting, setSubmitting] = useState(false)
  const [accessMode, setAccessMode] = useState<AgentAccessMode>(DEFAULT_ACCESS_MODE)
  const [webSearchEnabled, setWebSearchEnabled] = useState(false)
  const [includeCurrentNote, setIncludeCurrentNote] = useState(true)
  const [dictationBusy, setDictationBusy] = useState(false)
  const promptFiles = useComposerFiles(submitting || !agent)

  useEffect(() => {
    let cancelled = false
    void commands
      .agentGetPreferences()
      .then((preferences) => {
        if (cancelled) return
        setAccessMode(preferences.accessMode)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (activeTab?.type !== 'note' || !activeTab.entityId) return
    const label = activeTab.title || t('agentChat.composer.currentNote')
    // oxlint-disable-next-line react/set-state-in-effect -- seeds the removable current-note chip from the active tab
    setCurrentNoteAttachment({
      kind: 'current_note',
      ref_id: '__current__',
      label
    })
  }, [activeTab?.entityId, activeTab?.title, activeTab?.type, t])

  useEffect(() => {
    const focusTimer = window.setTimeout(() => promptEditorRef.current?.focus(), 0)

    return () => window.clearTimeout(focusTimer)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- conversationId is an intentional trigger: refocus the prompt on conversation switch
  }, [conversationId])

  const turnInFlight =
    agent && conversationId ? isConversationBusy(agent.state, conversationId) : false
  const queuedTurns = (conversationId && agent?.state.queuedTurns?.[conversationId]) || []
  // Anything still queued, even a message that was not sent, keeps new
  // messages behind it so the queue goes out in order.
  const queueing = turnInFlight || queuedTurns.length > 0
  const hasText = promptValue.text.trim().length > 0
  const canSend =
    Boolean(agent) && Boolean(sourceWindowId) && hasText && !submitting && model.providerReady
  const pickerQuery = pickerOpen ? (mentionQuery ?? '') : ''
  const effective = effectiveTurnPermissions(model.provider, { accessMode, webSearchEnabled })
  const computerAccess = effective.accessMode === 'computer_access'
  const turnPermissions = () => {
    return effective.accessMode !== DEFAULT_ACCESS_MODE || effective.webSearchEnabled
      ? effective
      : undefined
  }
  const insertTranscript = useCallback((text: string): void => {
    const editor = promptEditorRef.current
    if (!editor) return

    const existing = editor.getValue().text
    const needsSpace = existing.length > 0 && !/\s$/.test(existing)
    editor.insertText(needsSpace ? ` ${text}` : text)
    editor.focus()
  }, [])
  const triggerMention = useCallback((): void => {
    promptEditorRef.current?.focus()
    promptEditorRef.current?.insertMentionTrigger()
  }, [])
  const closePicker = useCallback(() => {
    setMentionQuery(null)
    setPickerOpen(false)
    setPickerItems([])
    setSelectedPickerIndex(-1)
  }, [])
  const pickMention = useCallback((attachment: MentionAttachment): void => {
    promptEditorRef.current?.insertMention(attachment)
    setMentionQuery(null)
    setPickerOpen(false)
    setPickerItems([])
    setSelectedPickerIndex(-1)
  }, [])
  const handleMentionKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!pickerOpen) return false

      if (event.key === 'ArrowDown' && pickerItems.length > 0) {
        event.preventDefault()
        setSelectedPickerIndex((current) => (current < 0 ? 0 : (current + 1) % pickerItems.length))
        return true
      }

      if (event.key === 'ArrowUp' && pickerItems.length > 0) {
        event.preventDefault()
        setSelectedPickerIndex((current) =>
          current < 0
            ? pickerItems.length - 1
            : (current - 1 + pickerItems.length) % pickerItems.length
        )
        return true
      }

      if (event.key === 'Enter' && !event.shiftKey && pickerItems.length > 0) {
        event.preventDefault()
        const index = selectedPickerIndex >= 0 ? selectedPickerIndex : 0
        const attachment = pickerItems[index]
        if (attachment) {
          pickMention(attachment)
          return true
        }
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        closePicker()
        return true
      }

      return false
    },
    [closePicker, pickMention, pickerItems, pickerOpen, selectedPickerIndex]
  )

  async function submit(): Promise<void> {
    const editorValue = promptEditorRef.current?.getValue() ?? promptValue
    const promptText = editorValue.text.trimEnd()
    if (!agent || !sourceWindowId || !promptText.trim() || submitting) return
    const currentText = appendMemryFileBlocks(promptText, promptFiles.files)
    const currentAttachments = dedupeAttachments([
      ...editorValue.attachments,
      ...(includeCurrentNote && currentNoteAttachment ? [currentNoteAttachment] : [])
    ])
    if (queueing && conversationId) {
      agent.dispatch({
        type: 'queue_turn',
        turn: {
          id: crypto.randomUUID(),
          conversationId,
          sourceWindowId,
          text: currentText,
          attachments: currentAttachments,
          backendOptions: model.backendOptions(),
          permissions: turnPermissions(),
          status: 'queued'
        }
      })
      promptEditorRef.current?.clear()
      promptFiles.clear()
      setPromptValue({ text: '', attachments: [], formatRanges: [] })
      closePicker()
      return
    }
    setSubmitting(true)
    try {
      const targetConversationId =
        conversationId ??
        (
          await agent.createConversation({
            backend: model.provider,
            ...(model.modelId ? { backendModel: model.modelId } : {})
          })
        ).id
      await agent.sendTurn({
        conversationId: targetConversationId,
        sourceWindowId,
        text: currentText,
        backendOptions: model.backendOptions(),
        permissions: turnPermissions(),
        attachments: currentAttachments
      })
      promptEditorRef.current?.clear()
      promptFiles.clear()
      setPromptValue({ text: '', attachments: [], formatRanges: [] })
      closePicker()
    } catch {
      // Agent context owns the user-facing error; leave the draft text in place.
    } finally {
      setSubmitting(false)
    }
  }

  useImperativeHandle(ref, () => ({
    send: async (text) => {
      if (!agent || !conversationId || !sourceWindowId) return
      try {
        await agent.sendTurn({
          conversationId,
          sourceWindowId,
          text,
          backendOptions: model.backendOptions(),
          permissions: turnPermissions(),
          attachments: []
        })
      } catch {
        // Agent context owns the user-facing error.
      }
    }
  }))

  function cancelTurn(): void {
    if (!agent || !conversationId || !turnInFlight) return

    promptEditorRef.current?.focus()
    void agent.cancelTurn(conversationId)
  }

  const attachedNote = includeCurrentNote ? currentNoteAttachment : null
  const toggleWebSearch = (): void => setWebSearchEnabled((value) => !value)
  const toggleCurrentNote = (): void => setIncludeCurrentNote((value) => !value)
  const toggleComputerAccess = (): void =>
    setAccessMode(computerAccess ? 'vault_only' : 'computer_access')

  return (
    <div className="relative p-2">
      {pickerOpen && (
        <RefPicker
          query={pickerQuery}
          selectedIndex={selectedPickerIndex}
          anchorRef={composerBoxRef}
          onItemsChange={setPickerItems}
          onPick={pickMention}
          onSelectedIndexChange={setSelectedPickerIndex}
          onClose={closePicker}
        />
      )}
      {agent?.state.error && (
        <div
          role="alert"
          className="mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
        >
          {isModelRejectedError(agent.state.error) && (
            <p className="mb-1 font-medium">{t('agentChat.errors.modelRejected')}</p>
          )}
          <p>{agent.state.error}</p>
        </div>
      )}
      {conversationId && (
        <QueuedTurns
          turns={queuedTurns}
          onEditingChange={(id, editing) =>
            agent?.dispatch({ type: 'set_queued_turn_editing', conversationId, id, editing })
          }
          onEdit={(id, text) =>
            agent?.dispatch({ type: 'edit_queued_turn', conversationId, id, text })
          }
          onRemove={(id) => agent?.dispatch({ type: 'remove_queued_turn', conversationId, id })}
          onSettled={() => promptEditorRef.current?.focus()}
        />
      )}
      <div className="relative flex flex-col">
        <ConnectedToolsTray />
        <div
          ref={composerBoxRef}
          data-testid="agent-composer-box"
          {...promptFiles.dropHandlers}
          className="relative flex min-h-[102px] cursor-text flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-2.5"
        >
          <ComposerChips
            currentNote={attachedNote?.label ?? null}
            files={promptFiles.files}
            webSearch={effective.webSearchEnabled}
            computerAccess={computerAccess}
            onRemoveCurrentNote={toggleCurrentNote}
            onRemoveFile={promptFiles.remove}
            onRemoveWebSearch={toggleWebSearch}
            onRemoveComputerAccess={toggleComputerAccess}
          />
          <div
            className="relative max-h-[180px] flex-1 overflow-y-auto"
            onPointerDown={(event) => {
              if (event.button !== 0) return
              if (
                event.target instanceof HTMLElement &&
                event.target.closest('[contenteditable="true"]')
              ) {
                return
              }
              event.preventDefault()
              promptEditorRef.current?.focus()
            }}
          >
            <AgentPromptEditor
              ref={promptEditorRef}
              disabled={submitting || !agent}
              editorClassName="!min-h-9 max-h-[180px] p-1 text-[13px] leading-[18px] [&_.is-editor-empty:first-child::before]:text-[13px]"
              placeholder={t('agentChat.composer.placeholder')}
              onEscape={closePicker}
              onMentionKeyDown={handleMentionKeyDown}
              onMentionQueryChange={(query) => {
                setMentionQuery(query)
                setPickerOpen(query !== null)
                if (query === null) {
                  setPickerItems([])
                  setSelectedPickerIndex(-1)
                }
              }}
              onSubmit={() => void submit()}
              onValueChange={setPromptValue}
            />
          </div>
          <ComposerFileRefusal refusal={promptFiles.refusal} />
          <div className="flex w-full items-center justify-between gap-2">
            <ComposerAddMenu
              disabled={submitting || !agent}
              boxRef={composerBoxRef}
              currentNoteIncluded={currentNoteAttachment ? includeCurrentNote : null}
              webSearch={effective.webSearchEnabled}
              computerAccess={computerAccess}
              canGrantAccess={AGENT_BACKEND_CAPABILITIES[model.provider].computerAccess}
              onToggleCurrentNote={toggleCurrentNote}
              onMention={triggerMention}
              onFiles={(files) => void promptFiles.add(files)}
              onToggleWebSearch={toggleWebSearch}
              onToggleComputerAccess={toggleComputerAccess}
              onFocusPrompt={() => promptEditorRef.current?.focus()}
            />
            <div className="flex min-w-0 items-center gap-1">
              <ComposerModelPicker
                {...model.picker}
                boxRef={composerBoxRef}
                onOpenProviderSettings={() => openSettings('agent-providers')}
              />
              {hasText && !dictationBusy ? (
                <Button
                  type="button"
                  aria-label={
                    queueing
                      ? t('agentChat.composer.queue.queueMessage')
                      : t('agentChat.composer.send')
                  }
                  disabled={!canSend}
                  onPointerDown={(event) => {
                    event.preventDefault()
                    void submit()
                  }}
                  onClick={() => void submit()}
                  className="size-7 rounded-md bg-tint p-0 text-tint-foreground hover:bg-tint-hover disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                >
                  <ArrowUp className="size-3.5" aria-hidden="true" />
                </Button>
              ) : (
                <VoiceDictationButton
                  disabled={submitting || !agent}
                  onTranscript={insertTranscript}
                  onBusyChange={setDictationBusy}
                />
              )}
              {turnInFlight && (
                <Button
                  type="button"
                  aria-label={t('agentChat.stop')}
                  disabled={!agent}
                  onClick={cancelTurn}
                  className="size-7 rounded-md bg-tint p-0 text-tint-foreground hover:bg-tint-hover"
                >
                  <Square className="size-3" aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
