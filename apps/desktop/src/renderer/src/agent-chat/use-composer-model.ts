import { useEffect, useRef, useState } from 'react'

import type {
  AgentBackendModelList,
  AgentBackendOptions,
  AgentCliBackendId,
  ClaudeEffort,
  CodexReasoningEffort,
  LocalReasoningEffort
} from '@memry/contracts/ipc-agent'
import { DEFAULT_CLAUDE_EFFORT } from '@memry/contracts/ipc-agent'
import { useT } from '@memry/i18n/renderer'

import { createLogger } from '@/lib/logger'
import { commands, type AgentLocalProviderSettings } from '../../../generated/bindings'
import { useAgentOptional } from './agent-context'
import {
  type AgentProvider,
  persistAgentModelPreference,
  readAgentModelPreference,
  subscribeAgentModelPreference
} from './agent-model-preference'
import type { ModelPickerState, PickerProvider } from './composer-model-picker'
import { type ModelRow, modelRowsFor, rowHasModel, rowModelId } from './composer-model-rows'
import {
  CLI_PROVIDER_LABEL_KEYS,
  DEFAULT_SELECTED_MODELS,
  EMPTY_MODEL_OPTIONS,
  MODEL_LABEL_FALLBACKS,
  catalogFor,
  cliAvailability,
  hasEffortControl,
  isCliProvider
} from './composer-models'
import {
  claudeReasoningOptions,
  codexReasoningOptions,
  effortControl,
  localReasoningOptions,
  tierLabelKeys
} from './composer-reasoning'

const DEFAULT_CODEX_REASONING: CodexReasoningEffort = 'medium'
const CLI_PROVIDERS: readonly AgentCliBackendId[] = ['claude_cli', 'codex_cli', 'antigravity_cli']
const log = createLogger('AgentChat:ComposerModel')

export interface ComposerModel {
  provider: AgentProvider
  /** The model id the turn names, or null to let the backend use its own default. */
  modelId: string | null
  providerReady: boolean
  backendOptions: () => AgentBackendOptions
  picker: ModelPickerState
}

/**
 * The provider, model and effort of the next turn: the saved pick, the open conversation's model,
 * and the live catalogues the picker lists.
 */
export function useComposerModel(conversationId: string | null): ComposerModel {
  const { t } = useT('common')
  const agent = useAgentOptional()
  const [storedPreference] = useState(readAgentModelPreference)
  const [selectedProvider, setSelectedProvider] = useState<AgentProvider>(
    storedPreference?.provider ?? 'claude_cli'
  )
  const [selectedModels, setSelectedModels] = useState<Record<AgentCliBackendId, string | null>>({
    ...DEFAULT_SELECTED_MODELS,
    ...storedPreference?.models
  })
  const [localModel, setLocalModel] = useState<string | null>(storedPreference?.localModel ?? null)
  const [modelOptions, setModelOptions] =
    useState<Record<AgentCliBackendId, AgentBackendModelList | null>>(EMPTY_MODEL_OPTIONS)
  const [localSettings, setLocalSettings] = useState<AgentLocalProviderSettings | null>(null)
  const [localModels, setLocalModels] = useState<string[] | null>(null)
  const [refreshingModels, setRefreshingModels] = useState(false)
  const inFlightModelsRef = useRef<Set<AgentCliBackendId>>(new Set())
  const modelRequestSeqRef = useRef<Partial<Record<AgentCliBackendId, number>>>({})
  const [claudeReasoning, setClaudeReasoning] = useState<ClaudeEffort>(
    storedPreference?.efforts?.claude_cli ?? DEFAULT_CLAUDE_EFFORT
  )
  const [codexReasoning, setCodexReasoning] = useState<CodexReasoningEffort>(
    storedPreference?.efforts?.codex_cli ?? DEFAULT_CODEX_REASONING
  )
  const [localReasoning, setLocalReasoning] = useState<LocalReasoningEffort>(
    storedPreference?.efforts?.local_openai_compatible ?? 'default'
  )

  const conversations = agent?.state.conversations
  const activeConversation = conversationId ? conversations?.[conversationId] : null
  const hasActiveConversation = Boolean(activeConversation)

  useEffect(() => {
    if (hasActiveConversation) return undefined
    return subscribeAgentModelPreference((pref) => {
      setSelectedProvider(pref.provider)
      setSelectedModels({ ...DEFAULT_SELECTED_MODELS, ...pref.models })
      if (pref.localModel !== undefined) setLocalModel(pref.localModel)
      if (pref.efforts?.claude_cli) setClaudeReasoning(pref.efforts.claude_cli)
      if (pref.efforts?.codex_cli) setCodexReasoning(pref.efforts.codex_cli)
      if (pref.efforts?.local_openai_compatible) {
        setLocalReasoning(pref.efforts.local_openai_compatible)
      }
    })
  }, [hasActiveConversation])
  const [syncedConversation, setSyncedConversation] = useState<{
    conversations: typeof conversations
    conversationId: typeof conversationId
  } | null>(null)
  if (
    syncedConversation?.conversations !== conversations ||
    syncedConversation?.conversationId !== conversationId
  ) {
    setSyncedConversation({ conversations, conversationId })
    if (activeConversation) {
      setSelectedProvider(activeConversation.backend)
      if (isCliProvider(activeConversation.backend)) {
        setSelectedModels((current) => ({
          ...current,
          [activeConversation.backend]: activeConversation.backendModel
        }))
      } else {
        setLocalModel(activeConversation.backendModel ?? null)
      }
    }
  }

  const backendStatuses = agent?.state.backendStatuses
  const {
    claude: claudeAvailable,
    codex: codexAvailable,
    antigravity: antigravityAvailable,
    runtimeUnavailable: agentRuntimeUnavailable
  } = cliAvailability(backendStatuses)
  // A CLI backend needs a positive detection, not merely the absence of a
  // negative one. `!== false` also passed while backendStatuses was still
  // undefined, so send stayed live through the bootstrap window and the turn
  // died on `Install Claude Code CLI …` — a configuration state reported as an
  // error because the button was offered before anything had been checked.
  //
  // The picker keeps the permissive `!== false` above: muting a row mid-load
  // would flicker, and picking an unavailable provider is recoverable.
  const providerReady = isCliProvider(selectedProvider)
    ? backendStatuses?.[selectedProvider]?.available === true
    : true
  const localProviderLabel = t('agentChat.composer.providers.local')
  const selectedBackendModel = isCliProvider(selectedProvider)
    ? selectedModels[selectedProvider]
    : null
  const cliModelLabel = (backend: AgentCliBackendId, modelId: string): string =>
    modelOptions[backend]?.models.find((model) => model.id === modelId)?.label ??
    MODEL_LABEL_FALLBACKS[backend][modelId] ??
    modelId
  const effectiveLocalModel =
    localModel ?? (localSettings?.model.trim() ? localSettings.model : null)
  const localConfigured =
    localSettings !== null &&
    (localSettings.model.trim().length > 0 || (localModels?.length ?? 0) > 0)
  const isLocal = selectedProvider === 'local_openai_compatible'
  const cliRows = (backend: AgentCliBackendId): ModelRow[] =>
    modelRowsFor(backend, catalogFor(modelOptions, backend), selectedModels[backend])
  const localModelIds = (() => {
    const ids = [...(localModels ?? [])]
    const configuredModel = localSettings?.model.trim()
    if (configuredModel && !ids.includes(configuredModel)) ids.unshift(configuredModel)
    return ids
  })()
  const selectedTierRow =
    selectedProvider === 'antigravity_cli' && selectedBackendModel
      ? cliRows('antigravity_cli').find(
          (row) => row.tiers.length > 0 && rowHasModel(row, selectedBackendModel)
        )
      : undefined
  const selectedTier =
    selectedTierRow?.tiers.find((tier) => tier.id === selectedBackendModel)?.effort ?? null
  const currentModelLabel = isCliProvider(selectedProvider)
    ? selectedBackendModel
      ? (selectedTierRow?.label ?? cliModelLabel(selectedProvider, selectedBackendModel))
      : t('agentChat.composer.models.providerDefault', {
          provider: t(CLI_PROVIDER_LABEL_KEYS[selectedProvider])
        })
    : (effectiveLocalModel ?? localProviderLabel)
  const backendOptions = (): AgentBackendOptions => {
    if (selectedProvider === 'local_openai_compatible') {
      return {
        backend: 'local_openai_compatible',
        toolsEnabled: true,
        // The backend owns whether the preset can use it, so this does not wait on settings.
        ...(localReasoning !== 'default' ? { reasoningEffort: localReasoning } : {}),
        ...(effectiveLocalModel ? { model: effectiveLocalModel } : {})
      }
    }
    if (selectedProvider === 'codex_cli') {
      return {
        backend: 'codex_cli',
        reasoningEffort: codexReasoning,
        ...(selectedBackendModel ? { model: selectedBackendModel } : {})
      }
    }
    if (selectedProvider === 'antigravity_cli') {
      return {
        backend: 'antigravity_cli',
        ...(selectedBackendModel ? { model: selectedBackendModel } : {})
      }
    }
    return {
      backend: 'claude_cli',
      claudeEffort: claudeReasoning,
      ...(selectedBackendModel ? { model: selectedBackendModel } : {})
    }
  }
  const persistPreference = (overrides: {
    provider?: AgentProvider
    models?: Record<AgentCliBackendId, string | null>
    claudeEffort?: ClaudeEffort
    codexEffort?: CodexReasoningEffort
    localEffort?: LocalReasoningEffort
    localModel?: string | null
  }): void => {
    persistAgentModelPreference({
      provider: overrides.provider ?? selectedProvider,
      models: overrides.models ?? selectedModels,
      efforts: {
        claude_cli: overrides.claudeEffort ?? claudeReasoning,
        codex_cli: overrides.codexEffort ?? codexReasoning,
        local_openai_compatible: overrides.localEffort ?? localReasoning
      },
      localModel: overrides.localModel !== undefined ? overrides.localModel : localModel
    })
  }
  const selectCliModel = (backend: AgentCliBackendId, model: string | null): void => {
    const nextModels = { ...selectedModels, [backend]: model }
    setSelectedProvider(backend)
    setSelectedModels(nextModels)
    persistPreference({ provider: backend, models: nextModels })
  }
  const selectLocalModel = (model: string): void => {
    setSelectedProvider('local_openai_compatible')
    setLocalModel(model)
    persistPreference({ provider: 'local_openai_compatible', localModel: model })
  }
  const selectRow = (provider: AgentProvider, row: ModelRow | null): void => {
    if (isCliProvider(provider)) {
      selectCliModel(provider, row ? rowModelId(row, selectedTier) : null)
    } else if (row) {
      selectLocalModel(row.id)
    }
  }
  /** A provider tab goes back to the model last used there. */
  const selectProvider = (provider: AgentProvider): void => {
    if (isCliProvider(provider)) {
      selectCliModel(provider, selectedModels[provider])
      return
    }
    const model = effectiveLocalModel ?? localModelIds[0]
    if (model) selectLocalModel(model)
  }
  const effort = (() => {
    if (selectedTierRow && selectedTier) {
      const options = selectedTierRow.tiers.map((tier) => ({
        value: tier.effort,
        labelKey: tierLabelKeys[tier.effort]
      }))
      return effortControl(options, selectedTier, (value) =>
        selectCliModel('antigravity_cli', rowModelId(selectedTierRow, value))
      )
    }
    if (!hasEffortControl(selectedProvider, localSettings)) return null
    if (isLocal) {
      return effortControl(localReasoningOptions, localReasoning, (value) => {
        setLocalReasoning(value)
        persistPreference({ localEffort: value })
      })
    }
    if (selectedProvider === 'codex_cli') {
      return effortControl(codexReasoningOptions, codexReasoning, (value) => {
        setCodexReasoning(value)
        persistPreference({ codexEffort: value })
      })
    }
    return effortControl(claudeReasoningOptions, claudeReasoning, (value) => {
      setClaudeReasoning(value)
      persistPreference({ claudeEffort: value })
    })
  })()
  const modelSettingsAriaLabel = t('agentChat.composer.modelSettingsLabel', {
    model: currentModelLabel,
    settings: effort
      ? t(effort.labelKeys[effort.index] ?? '')
      : isCliProvider(selectedProvider)
        ? t(CLI_PROVIDER_LABEL_KEYS[selectedProvider])
        : localProviderLabel
  })
  const loadModelOptions = async (provider: AgentCliBackendId, refresh = false): Promise<void> => {
    if (!refresh && inFlightModelsRef.current.has(provider)) return
    const seq = (modelRequestSeqRef.current[provider] ?? 0) + 1
    modelRequestSeqRef.current[provider] = seq
    inFlightModelsRef.current.add(provider)
    try {
      const result = await commands.agentListBackendModels(
        refresh ? { backend: provider, refresh: true } : { backend: provider }
      )
      if (modelRequestSeqRef.current[provider] !== seq) return
      setModelOptions((current) => ({ ...current, [provider]: result }))
    } catch (error) {
      log.warn('Failed to load backend model list', { provider, refresh, error })
      if (modelRequestSeqRef.current[provider] !== seq) return
      setModelOptions((current) =>
        current[provider]
          ? current
          : {
              ...current,
              [provider]: {
                backend: provider,
                supportsCustomModel: true,
                models: []
              }
            }
      )
    } finally {
      if (modelRequestSeqRef.current[provider] === seq) {
        inFlightModelsRef.current.delete(provider)
      }
    }
  }
  const loadLocalProviderData = async (refresh = false): Promise<void> => {
    if (!refresh && localSettings !== null && localModels !== null) return
    try {
      const settings = await commands.agentGetLocalProviderSettings()
      setLocalSettings(settings)
    } catch (error) {
      log.warn('Failed to read local provider settings', error)
      setLocalSettings(null)
    }
    try {
      const list = await commands.agentListLocalModels()
      setLocalModels(list.models)
    } catch (error) {
      log.warn('Failed to list local provider models', error)
      setLocalModels([])
    }
  }
  const handleSettingsMenuOpenChange = (open: boolean): void => {
    if (!open) return
    if (claudeAvailable) void loadModelOptions('claude_cli')
    if (codexAvailable) void loadModelOptions('codex_cli')
    if (antigravityAvailable) void loadModelOptions('antigravity_cli')
    void loadLocalProviderData()
  }
  const handleRefreshModels = (): void => {
    setRefreshingModels(true)
    const tasks: Promise<void>[] = [loadLocalProviderData(true)]
    if (claudeAvailable) tasks.push(loadModelOptions('claude_cli', true))
    if (codexAvailable) tasks.push(loadModelOptions('codex_cli', true))
    if (antigravityAvailable) tasks.push(loadModelOptions('antigravity_cli', true))
    void Promise.allSettled(tasks).finally(() => setRefreshingModels(false))
  }
  const cliAvailable: Record<AgentCliBackendId, boolean> = {
    claude_cli: claudeAvailable,
    codex_cli: codexAvailable,
    antigravity_cli: antigravityAvailable
  }
  const pickerProviders: PickerProvider[] = CLI_PROVIDERS.filter(
    (backend) => cliAvailable[backend]
  ).map((backend) => {
    const label = t(CLI_PROVIDER_LABEL_KEYS[backend])
    return {
      id: backend,
      label,
      rows: cliRows(backend),
      defaultLabel: t('agentChat.composer.models.providerDefault', { provider: label })
    }
  })
  if (localConfigured || isLocal) {
    pickerProviders.push({
      id: 'local_openai_compatible',
      label: localProviderLabel,
      rows: localModelIds.map((id) => ({ id, label: id, tiers: [] })),
      defaultLabel: null
    })
  }
  const allProvidersConnected =
    CLI_PROVIDERS.every((backend) => cliAvailable[backend]) &&
    (localConfigured || localSettings === null)

  return {
    provider: selectedProvider,
    modelId: isLocal ? effectiveLocalModel : selectedBackendModel,
    providerReady,
    backendOptions,
    picker: {
      ariaLabel: modelSettingsAriaLabel,
      modelLabel: currentModelLabel,
      providerReady,
      providers: pickerProviders,
      selectedProvider,
      selectedModel: isLocal ? effectiveLocalModel : selectedBackendModel,
      effort,
      addProviderLabel: allProvidersConnected
        ? null
        : agentRuntimeUnavailable
          ? t('agentChat.composer.models.runtimeUnavailable')
          : t('agentChat.composer.models.addProvider'),
      setupLabel: agentRuntimeUnavailable
        ? t('agentChat.composer.models.runtimeUnavailable')
        : t('agentChat.composer.models.cliSetup'),
      refreshing: refreshingModels,
      onOpenChange: handleSettingsMenuOpenChange,
      onSelectProvider: selectProvider,
      onSelectRow: selectRow,
      onSelectCustomModel: (provider, modelId) => {
        if (isCliProvider(provider)) selectCliModel(provider, modelId)
      },
      onRefresh: handleRefreshModels
    }
  }
}
