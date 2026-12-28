import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'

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
import { ComposerFileRefusal, type ComposerFile, useComposerFiles } from './composer-files'
import { appendMemryFileBlocks } from './memry-file-block'
import {
  AgentPromptEditor,
  type AgentPromptEditorHandle,
  type AgentPromptValue
} from './agent-prompt-editor'
import { useAgentActionsOptional, useAgentMetaOptional } from './agent-context'
import { isConversationBusy } from './agent-context.reducer'
import {
  type AgentComposerDraft,
  type AgentDraftStore,
  isAgentDraftEmpty
} from './agent-draft-store'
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
const EMPTY_PROMPT_VALUE: AgentPromptValue = {
  text: '',
  attachments: [],
  formatRanges: []
}

export function Composer({
  conversationId,
  sourceWindowId,
  ref
}: ComposerProps): React.JSX.Element {
  const { t } = useT('common')
  const actions = useAgentActionsOptional()
  const meta = useAgentMetaOptional()
  const hasAgent = Boolean(actions && meta)
  const drafts = actions?.drafts
  const activeTab = useActiveTab()
  const { open: openSettings } = useSettingsModal()
  const model = useComposerModel(conversationId)
  const promptEditorRef = useRef<AgentPromptEditorHandle>(null)
  const composerBoxRef = useRef<HTMLDivElement>(null)
  const [composerInstanceId] = useState(() => Symbol('agent-composer'))
  const [initialDraft] = useState<AgentComposerDraft | null>(
    () => drafts?.get(conversationId) ?? null
  )
  const [promptValue, setPromptValue] = useState<AgentPromptValue>(
    () => initialDraft?.value ?? EMPTY_PROMPT_VALUE
  )
  const promptValueRef = useRef<AgentPromptValue>(promptValue)
  const conversationIdRef = useRef<string | null>(conversationId)
  const pendingNewConversationSubmitRef = useRef(false)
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
  const handleFilesChange = useCallback(
    (nextFiles: ComposerFile[]): void => {
      if (!drafts) return
      const currentValue = promptValueRef.current
      if (isAgentDraftEmpty(currentValue, nextFiles)) {
        drafts.clear(conversationIdRef.current, composerInstanceId)
        return
      }
      drafts.set(
        conversationIdRef.current,
        {
          doc: promptEditorRef.current?.getDoc() ?? null,
          value: currentValue,
          files: nextFiles
        },
        composerInstanceId
      )
    },
    [composerInstanceId, drafts]
  )
  const promptFiles = useComposerFiles(submitting || !hasAgent, {
    initialFiles: initialDraft?.files,
    onFilesChange: handleFilesChange
  })
  const promptFilesRef = useRef(promptFiles)

  useLayoutEffect(() => {
    conversationIdRef.current = conversationId
    promptFilesRef.current = promptFiles
  }, [conversationId, promptFiles])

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

  const turnInFlight = meta && conversationId ? isConversationBusy(meta, conversationId) : false
  const queuedTurns = (conversationId && meta?.queuedTurns?.[conversationId]) || []
  // Anything still queued, even a message that was not sent, keeps new
  // messages behind it so the queue goes out in order.
  const queueing = turnInFlight || queuedTurns.length > 0
  const hasText = promptValue.text.trim().length > 0
  const canSend =
    hasAgent && Boolean(sourceWindowId) && hasText && !submitting && model.providerReady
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
  const applyDraft = useCallback(
    (draft: AgentComposerDraft | null): void => {
      const nextValue =
        promptEditorRef.current?.setDoc(draft?.doc ?? null) ?? draft?.value ?? EMPTY_PROMPT_VALUE
      promptValueRef.current = nextValue
      setPromptValue(nextValue)
      promptFilesRef.current.replace(draft?.files ?? [])
      closePicker()
    },
    [closePicker]
  )
  const handlePromptValueChange = useCallback(
    (nextValue: AgentPromptValue): void => {
      promptValueRef.current = nextValue
      setPromptValue(nextValue)
      if (!drafts) return
      const currentFiles = promptFilesRef.current.getFiles()
      if (isAgentDraftEmpty(nextValue, currentFiles)) {
        drafts.clear(conversationIdRef.current, composerInstanceId)
        return
      }
      drafts.set(
        conversationIdRef.current,
        {
          doc: promptEditorRef.current?.getDoc() ?? null,
          value: nextValue,
          files: currentFiles
        },
        composerInstanceId
      )
    },
    [composerInstanceId, drafts]
  )
  const getRestoreDoc = useCallback(
    () => drafts?.get(conversationIdRef.current)?.doc ?? null,
    [drafts]
  )

  const syncedDraftTargetRef = useRef<{
    drafts: AgentDraftStore | undefined
    conversationId: string | null
  }>({ drafts, conversationId })

  useEffect(() => {
    const previous = syncedDraftTargetRef.current
    if (previous.drafts !== drafts || previous.conversationId !== conversationId) {
      const midNewChatSubmit =
        pendingNewConversationSubmitRef.current &&
        previous.conversationId === null &&
        conversationId !== null
      syncedDraftTargetRef.current = { drafts, conversationId }
      // Submitting a brand-new chat creates a conversation before `sendTurn` finishes;
      // keep the editor intact here and let `submit()` move/clear the draft once resolved.
      if (!midNewChatSubmit) {
        // oxlint-disable-next-line react/set-state-in-effect, react-you-might-not-need-an-effect/no-pass-live-state-to-parent -- swaps local editor, prompt state, and attached files to the new conversation's stored draft
        applyDraft(drafts?.get(conversationId) ?? null)
      }
    }
    return drafts?.subscribe(conversationId, applyDraft, composerInstanceId)
  }, [applyDraft, composerInstanceId, conversationId, drafts])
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
    if (!actions || !meta || !sourceWindowId || !promptText.trim() || submitting) return
    const currentText = appendMemryFileBlocks(promptText, promptFiles.files)
    const currentAttachments = dedupeAttachments([
      ...editorValue.attachments,
      ...(includeCurrentNote && currentNoteAttachment ? [currentNoteAttachment] : [])
    ])
    const originConversationId = conversationId
    if (queueing && originConversationId) {
      actions.dispatch({
        type: 'queue_turn',
        turn: {
          id: crypto.randomUUID(),
          conversationId: originConversationId,
          sourceWindowId,
          text: currentText,
          attachments: currentAttachments,
          backendOptions: model.backendOptions(),
          permissions: turnPermissions(),
          status: 'queued'
        }
      })
      drafts?.clear(originConversationId, composerInstanceId)
      promptFiles.clear()
      promptEditorRef.current?.setDoc(null)
      promptValueRef.current = EMPTY_PROMPT_VALUE
      setPromptValue(EMPTY_PROMPT_VALUE)
      closePicker()
      return
    }
    setSubmitting(true)
    pendingNewConversationSubmitRef.current = originConversationId === null
    try {
      const targetConversationId =
        originConversationId ??
        (
          await actions.createConversation({
            backend: model.provider,
            ...(model.modelId ? { backendModel: model.modelId } : {})
          })
        ).id
      if (originConversationId === null) {
        drafts?.move(null, targetConversationId, composerInstanceId)
      }
      await actions.sendTurn({
        conversationId: targetConversationId,
        sourceWindowId,
        text: currentText,
        backendOptions: model.backendOptions(),
        permissions: turnPermissions(),
        attachments: currentAttachments
      })
      drafts?.clear(targetConversationId, composerInstanceId)
      const stillOnSubmittedConversation =
        conversationIdRef.current === targetConversationId ||
        conversationIdRef.current === originConversationId
      if (stillOnSubmittedConversation) {
        promptFiles.clear()
        promptEditorRef.current?.setDoc(null)
        promptValueRef.current = EMPTY_PROMPT_VALUE
        setPromptValue(EMPTY_PROMPT_VALUE)
        closePicker()
      }
    } catch {
      // Agent context owns the user-facing error; leave the draft text in place.
    } finally {
      pendingNewConversationSubmitRef.current = false
      setSubmitting(false)
    }
  }

  useImperativeHandle(ref, () => ({
    send: async (text) => {
      if (!actions || !conversationId || !sourceWindowId) return
      try {
        await actions.sendTurn({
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
    if (!actions || !conversationId || !turnInFlight) return

    promptEditorRef.current?.focus()
    void actions.cancelTurn(conversationId)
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
      {meta?.error && (
        <div
          role="alert"
          className="mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
        >
          {isModelRejectedError(meta.error) && (
            <p className="mb-1 font-medium">{t('agentChat.errors.modelRejected')}</p>
          )}
          <p>{meta.error}</p>
        </div>
      )}
      {conversationId && (
        <QueuedTurns
          turns={queuedTurns}
          onEditingChange={(id, editing) =>
            actions?.dispatch({ type: 'set_queued_turn_editing', conversationId, id, editing })
          }
          onEdit={(id, text) =>
            actions?.dispatch({ type: 'edit_queued_turn', conversationId, id, text })
          }
          onRemove={(id) => actions?.dispatch({ type: 'remove_queued_turn', conversationId, id })}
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
              disabled={submitting || !hasAgent}
              initialDoc={initialDraft?.doc ?? null}
              getRestoreDoc={getRestoreDoc}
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
              onValueChange={handlePromptValueChange}
            />
          </div>
          <ComposerFileRefusal refusal={promptFiles.refusal} />
          <div className="flex w-full items-center justify-between gap-2">
            <ComposerAddMenu
              disabled={submitting || !hasAgent}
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
                  disabled={submitting || !hasAgent}
                  onTranscript={insertTranscript}
                  onBusyChange={setDictationBusy}
                />
              )}
              {turnInFlight && (
                <Button
                  type="button"
                  aria-label={t('agentChat.stop')}
                  disabled={!hasAgent}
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
