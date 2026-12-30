import { useState, useCallback, useEffect, useRef } from 'react'
import { Switch } from '@/components/ui/switch'
import { toast } from 'sonner'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { AIInlineSettings as AIInlineSettingsPanel } from './ai-inline-section'
import { AgentProvidersSection } from './agent-providers-section'
import { AiOnDeviceTab } from './ai-on-device-tab'
import { SummarizeLongNotesRow } from './summarize-long-notes-row'
import { AgentMcpSection } from './agent-mcp-section'
import { CommandLineSettings } from './command-line-section'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useT } from '@memry/i18n/renderer'
import { settingsService } from '@/services/settings-service'
import { subscribeToEvent } from '@/services/tauri-event'
import {
  commands,
  events,
  type AgentLocalProviderSettings,
  type AiModelStatus,
  type VoiceModelStatus
} from '../../../../generated/bindings'
import {
  VOICE_TRANSCRIPTION_SETTINGS_DEFAULTS,
  type VoiceTranscriptionLanguage,
  type VoiceTranscriptionSettings
} from '@memry/contracts/settings-schemas'
import {
  SettingsHeader,
  SettingsGroup,
  SettingRow,
  ACCENT_SWITCH
} from '@/components/settings/settings-primitives'
import type { FoldAgentChoice } from '@memry/contracts/note-fold'
import type { SettingsFocusTarget } from '@/contexts/settings-modal-context'

const log = createLogger('Page:Settings:AI')

export type AISettingsTab = 'providers' | 'on-device' | 'connect'

const AI_TABS_LIST =
  'h-auto w-full justify-start gap-5 rounded-none border-b border-border bg-transparent p-0'
const AI_TAB =
  'rounded-sm border-b-2 border-transparent bg-transparent px-0 pb-2 pt-0 text-[13px]/4 text-muted-foreground shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:rounded-none data-[state=active]:border-[var(--tint)] data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none'

interface AISettingsProps {
  initialTab?: AISettingsTab
  /** Only `voice-local-model` targets this section; other targets are ignored. */
  focusTarget?: SettingsFocusTarget | null
  focusRequestId?: number
  onVoiceReady?: () => void
}

export function AISettings({
  initialTab = 'providers',
  focusTarget = null,
  onVoiceReady,
  focusRequestId = 0
}: AISettingsProps = {}) {
  const { t } = useT('settings')
  const [settings, setSettings] = useState<{
    enabled: boolean
    imageEmbeddings: boolean
    summarizeLongNotes: boolean
    summarizeAgent: FoldAgentChoice
  }>({
    enabled: false,
    imageEmbeddings: true,
    summarizeLongNotes: false,
    summarizeAgent: 'auto'
  })
  const [tab, setTab] = useState<AISettingsTab>(
    focusTarget === 'voice-local-model' || focusTarget === 'ai-on-device' ? 'on-device' : initialTab
  )
  const [localProvider, setLocalProvider] = useState<AgentLocalProviderSettings | null>(null)
  const [modelStatus, setModelStatus] = useState<AiModelStatus | null>(null)
  const [voiceSettings, setVoiceSettings] = useState<VoiceTranscriptionSettings>(
    VOICE_TRANSCRIPTION_SETTINGS_DEFAULTS
  )
  const [voiceModelStatus, setVoiceModelStatus] = useState<VoiceModelStatus | null>(null)
  const [voiceApiKey, setVoiceApiKey] = useState('')
  const [hasVoiceApiKey, setHasVoiceApiKey] = useState(false)
  const [showVoiceApiKey, setShowVoiceApiKey] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isLoadingModel, setIsLoadingModel] = useState(false)
  const [isDownloadingVoiceModel, setIsDownloadingVoiceModel] = useState(false)
  const [voiceModelProgress, setVoiceModelProgress] = useState<{
    progress: number
    phase: string
    status?: string
  } | null>(null)
  const [isReindexing, setIsReindexing] = useState(false)
  const [reindexProgress, setReindexProgress] = useState<{
    current: number
    total: number
    phase: string
  } | null>(null)
  const [voiceModelFocusRequestId, setVoiceModelFocusRequestId] = useState<number | null>(null)

  const voiceSetup = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    voiceSetup.current = focusTarget === 'voice-local-model' ? onVoiceReady : undefined
    return () => {
      voiceSetup.current = undefined
    }
  }, [focusTarget, onVoiceReady])

  const updateVoiceStatus = useCallback((status: VoiceModelStatus) => {
    setVoiceModelStatus(status)
    if (status.downloaded && voiceSetup.current) {
      const resume = voiceSetup.current
      voiceSetup.current = undefined
      resume()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // Each part loads on its own: one that fails (a domain not ported yet) keeps the rest.
      const [aiSettings, status, voiceConfig, voiceStatus, voiceKeyStatus] =
        await Promise.allSettled([
          settingsService.getAISettings(),
          commands.aiGetModelStatus(),
          settingsService.getVoiceTranscriptionSettings(),
          settingsService.getVoiceModelStatus(),
          settingsService.getVoiceTranscriptionOpenAIKeyStatus()
        ])
      if (cancelled) return
      for (const part of [aiSettings, status, voiceConfig, voiceStatus, voiceKeyStatus]) {
        if (part.status === 'rejected') log.error('Failed to load AI settings:', part.reason)
      }
      if (aiSettings.status === 'fulfilled') {
        setSettings((prev) => ({ ...prev, ...aiSettings.value }))
      }
      if (status.status === 'fulfilled') setModelStatus(status.value)
      if (voiceConfig.status === 'fulfilled') {
        setVoiceSettings({ ...VOICE_TRANSCRIPTION_SETTINGS_DEFAULTS, ...voiceConfig.value })
      }
      if (voiceStatus.status === 'fulfilled') updateVoiceStatus(voiceStatus.value)
      if (voiceKeyStatus.status === 'fulfilled') setHasVoiceApiKey(voiceKeyStatus.value.hasApiKey)
      setIsLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [updateVoiceStatus])

  useEffect(() => {
    let completeTimeout: ReturnType<typeof setTimeout> | null = null

    const unsubscribe = subscribeToEvent(events.aiEmbeddingProgressEvent, (event) => {
      if (event.phase === 'downloading' || event.phase === 'loading') {
        setIsLoadingModel(true)
        setReindexProgress({
          current: event.progress ?? 0,
          total: 100,
          phase: event.phase
        })
      } else if (event.phase === 'ready') {
        setIsLoadingModel(false)
        setReindexProgress(null)
        void commands.aiGetModelStatus().then(setModelStatus)
      } else if (event.phase === 'error') {
        setIsLoadingModel(false)
        setReindexProgress(null)
        setModelStatus((prev) =>
          prev ? { ...prev, error: event.status ?? t('ai.unknownError') } : null
        )
      } else {
        setReindexProgress({
          current: event.current ?? 0,
          total: event.total ?? 0,
          phase: event.phase
        })
        if (event.phase === 'complete') {
          if (completeTimeout) clearTimeout(completeTimeout)
          completeTimeout = setTimeout(() => {
            setIsReindexing(false)
            setReindexProgress(null)
            void commands.aiGetModelStatus().then(setModelStatus)
          }, 1000)
        }
      }
    })

    return () => {
      if (completeTimeout) clearTimeout(completeTimeout)
      unsubscribe()
    }
  }, [t])

  useEffect(() => {
    const unsubscribe = subscribeToEvent(events.voiceModelProgressEvent, (event) => {
      if (event.phase === 'downloading' || event.phase === 'loading') {
        setIsDownloadingVoiceModel(true)
        setVoiceModelProgress({
          progress: event.progress,
          phase: event.phase,
          status: event.status
        })
        return
      }

      if (event.phase === 'ready') {
        setIsDownloadingVoiceModel(false)
        setVoiceModelProgress(null)
        void settingsService
          .getVoiceModelStatus()
          .then(updateVoiceStatus)
          .catch((error: unknown) => log.error('Failed to read voice packs:', error))
        return
      }

      if (event.phase === 'error') {
        setIsDownloadingVoiceModel(false)
        setVoiceModelProgress(null)
        setVoiceModelStatus((prev) =>
          prev ? { ...prev, loading: false, error: event.status || t('ai.unknownError') } : null
        )
      }
    })

    return unsubscribe
  }, [t, updateVoiceStatus])

  // The active focus request for this row, derived from props during render
  // (React-recommended "adjust state on prop change" pattern). The timer effect
  // below clears it after the heartbeat animation completes.
  const voiceModelFocusSignal =
    focusTarget === 'voice-local-model' && !isLoading ? focusRequestId : null
  const [lastVoiceModelFocusSignal, setLastVoiceModelFocusSignal] = useState<number | null>(null)
  if (voiceModelFocusSignal !== lastVoiceModelFocusSignal) {
    setLastVoiceModelFocusSignal(voiceModelFocusSignal)
    setVoiceModelFocusRequestId(voiceModelFocusSignal)
    if (voiceModelFocusSignal !== null) setTab('on-device')
  }

  useEffect(() => {
    if (voiceModelFocusRequestId === null) return undefined
    const timeout = window.setTimeout(() => setVoiceModelFocusRequestId(null), 2700)
    return () => window.clearTimeout(timeout)
  }, [voiceModelFocusRequestId])

  const handleToggleEnabled = useCallback(
    async (enabled: boolean) => {
      try {
        const result = await settingsService.setAISettings({ enabled })
        if (result.success) {
          setSettings((prev) => ({ ...prev, enabled }))
          toast.success(enabled ? t('ai.enable.enabled') : t('ai.enable.disabled'))
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.enable.error')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.enable.error')))
      }
    },
    [t]
  )

  const handleToggleImageEmbeddings = useCallback(
    async (imageEmbeddings: boolean) => {
      try {
        const result = await settingsService.setAISettings({ imageEmbeddings })
        if (result.success) {
          setSettings((prev) => ({ ...prev, imageEmbeddings }))
          toast.success(
            imageEmbeddings ? t('ai.imageSearch.enabled') : t('ai.imageSearch.disabled')
          )
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.enable.error')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.enable.error')))
      }
    },
    [t]
  )

  const handleLoadModel = useCallback(async () => {
    setIsLoadingModel(true)
    try {
      const result = await commands.aiLoadModel()
      if (result.success) {
        toast.success(result.message || t('ai.embedding.loadSuccess'))
        const status = await commands.aiGetModelStatus()
        setModelStatus(status)
      } else {
        toast.error(extractErrorMessage(result.error, t('ai.embedding.loadFailed')))
      }
    } catch (error) {
      toast.error(extractErrorMessage(error, t('ai.embedding.loadFailed')))
    } finally {
      setIsLoadingModel(false)
    }
  }, [t])

  const handleReindexEmbeddings = useCallback(async () => {
    setIsReindexing(true)
    setReindexProgress({ current: 0, total: 0, phase: 'scanning' })
    try {
      const result = await commands.aiReindexEmbeddings()
      if (result.success) {
        toast.success(
          t('ai.embedding.reindexed', {
            computed: result.computed ?? 0,
            skipped: result.skipped ?? 0
          })
        )
        setIsReindexing(false)
      } else {
        toast.error(extractErrorMessage(result.error, t('ai.embedding.reindexFailed')))
        setIsReindexing(false)
        setReindexProgress(null)
      }
    } catch (error) {
      toast.error(extractErrorMessage(error, t('ai.embedding.reindexFailed')))
      setIsReindexing(false)
      setReindexProgress(null)
    }
  }, [t])

  const handleVoiceProviderChange = useCallback(
    async (provider: 'local' | 'openai') => {
      try {
        const result = await settingsService.setVoiceTranscriptionSettings({ provider })
        if (result.success) {
          setVoiceSettings((prev) => ({ ...prev, provider }))
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.voice.providerError')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.voice.providerError')))
      }
    },
    [t]
  )

  const handleVoiceMemoNameModeChange = useCallback(
    async (memoNameMode: VoiceTranscriptionSettings['memoNameMode']) => {
      try {
        const result = await settingsService.setVoiceTranscriptionSettings({ memoNameMode })
        if (result.success) {
          setVoiceSettings((prev) => ({ ...prev, memoNameMode }))
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.voice.namingError')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.voice.namingError')))
      }
    },
    [t]
  )

  const handleVoiceLanguageChange = useCallback(
    async (language: VoiceTranscriptionLanguage) => {
      try {
        const result = await settingsService.setVoiceTranscriptionSettings({ language })
        if (result.success) {
          setVoiceSettings((prev) => ({ ...prev, language }))
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.voice.languageError')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.voice.languageError')))
      }
    },
    [t]
  )

  const handleToggleAudioSearch = useCallback(
    async (audioSearch: boolean) => {
      try {
        const result = await settingsService.setVoiceTranscriptionSettings({ audioSearch })
        if (result.success) {
          setVoiceSettings((prev) => ({ ...prev, audioSearch }))
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.voice.audioSearchError')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.voice.audioSearchError')))
      }
    },
    [t]
  )

  const handleDownloadVoiceModel = useCallback(
    async (language: string) => {
      setIsDownloadingVoiceModel(true)
      try {
        const result = await settingsService.downloadVoiceModel(language)
        if (result.success) {
          toast.success(t('ai.voice.downloadedToast'))
          const status = await settingsService.getVoiceModelStatus()
          updateVoiceStatus(status)
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.voice.downloadError')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.voice.downloadError')))
      } finally {
        setIsDownloadingVoiceModel(false)
      }
    },
    [t, updateVoiceStatus]
  )

  const handleSaveVoiceApiKey = useCallback(async () => {
    if (!voiceApiKey.trim()) {
      return
    }

    try {
      const result = await settingsService.setVoiceTranscriptionOpenAIKey(voiceApiKey)
      if (result.success) {
        setVoiceApiKey('')
        setHasVoiceApiKey(true)
        toast.success(t('ai.voice.keySavedToast'))
      } else {
        toast.error(extractErrorMessage(result.error, t('ai.voice.keySaveError')))
      }
    } catch (error) {
      toast.error(extractErrorMessage(error, t('ai.voice.keySaveError')))
    }
  }, [voiceApiKey, t])

  if (isLoading) {
    return (
      <div className="flex flex-col">
        <SettingsHeader title={t('ai.header.title')} subtitle={t('ai.header.loading')} />
      </div>
    )
  }

  return (
    <div className="flex flex-col text-xs/4">
      <SettingsHeader title={t('ai.header.title')} subtitle={t('ai.header.subtitle')} />

      <SettingsGroup>
        <SettingRow label={t('ai.enable.label')} description={t('ai.enable.description')}>
          <Switch
            checked={settings.enabled}
            onCheckedChange={(...args) => void handleToggleEnabled(...args)}
            className={ACCENT_SWITCH}
          />
        </SettingRow>
        {settings.enabled && (
          <SummarizeLongNotesRow
            checked={settings.summarizeLongNotes}
            onSaved={(summarizeLongNotes) =>
              setSettings((prev) => ({ ...prev, summarizeLongNotes }))
            }
            agent={settings.summarizeAgent}
            onOpenProviders={() => setTab('providers')}
            refreshKey={`${tab}:${localProvider?.baseUrl ?? ''}:${localProvider?.model ?? ''}`}
          />
        )}
        {settings.enabled && (
          <SettingRow
            label={t('ai.imageSearch.label')}
            description={t('ai.imageSearch.description')}
          >
            <Switch
              checked={settings.imageEmbeddings}
              onCheckedChange={(...args) => void handleToggleImageEmbeddings(...args)}
              className={ACCENT_SWITCH}
            />
          </SettingRow>
        )}
      </SettingsGroup>

      {settings.enabled && (
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
        <Tabs value={tab} onValueChange={(value) => setTab(value as AISettingsTab)}>
          <TabsList className={AI_TABS_LIST}>
            <TabsTrigger value="providers" className={AI_TAB}>
              {t('ai.tabs.providers')}
            </TabsTrigger>
            <TabsTrigger value="on-device" className={AI_TAB}>
              {t('ai.tabs.onDevice')}
            </TabsTrigger>
            <TabsTrigger value="connect" className={AI_TAB}>
              {t('ai.tabs.connect')}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="providers" className="mt-6">
            <AgentProvidersSection
              embedded
              defaultAgent={settings.summarizeAgent}
              onDefaultAgentSaved={(summarizeAgent) =>
                setSettings((prev) => ({ ...prev, summarizeAgent }))
              }
              onLocalProviderChange={setLocalProvider}
              inlineSlot={<AIInlineSettingsPanel localProvider={localProvider} />}
            />
          </TabsContent>

          <TabsContent value="on-device" className="mt-6">
            <AiOnDeviceTab
              aiEnabled={settings.enabled}
              modelStatus={modelStatus}
              isLoadingModel={isLoadingModel}
              isReindexing={isReindexing}
              reindexProgress={reindexProgress}
              voiceSettings={voiceSettings}
              voiceModelStatus={voiceModelStatus}
              isDownloadingVoiceModel={isDownloadingVoiceModel}
              voiceModelProgress={voiceModelProgress}
              voiceModelFocusRequestId={voiceModelFocusRequestId}
              voiceApiKey={voiceApiKey}
              hasVoiceApiKey={hasVoiceApiKey}
              showVoiceApiKey={showVoiceApiKey}
              onLoadModel={() => void handleLoadModel()}
              onReindexEmbeddings={() => void handleReindexEmbeddings()}
              onDownloadVoiceModel={(language) => void handleDownloadVoiceModel(language)}
              onVoiceProviderChange={(provider) => void handleVoiceProviderChange(provider)}
              onVoiceMemoNameModeChange={(mode) => void handleVoiceMemoNameModeChange(mode)}
              onVoiceLanguageChange={(lang) => void handleVoiceLanguageChange(lang)}
              onToggleAudioSearch={(enabled) => void handleToggleAudioSearch(enabled)}
              onVoiceApiKeyChange={setVoiceApiKey}
              onToggleShowVoiceApiKey={() => setShowVoiceApiKey((visible) => !visible)}
              onSaveVoiceApiKey={() => void handleSaveVoiceApiKey()}
            />
          </TabsContent>

          <TabsContent value="connect" className="mt-6">
            <AgentMcpSection embedded />
            <div id="settings-anchor-command-line">
              <CommandLineSettings embedded />
            </div>
          </TabsContent>
        </Tabs>
      )}
    </div>
  )
}
