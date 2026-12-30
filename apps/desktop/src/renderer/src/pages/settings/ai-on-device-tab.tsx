import { useMemo, useState, useRef, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Loader2, Eye, EyeOff } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import type { AiModelStatus, VoiceModelStatus } from '../../../../generated/bindings'
import {
  VOICE_TRANSCRIPTION_LANGUAGES,
  type VoiceTranscriptionLanguage,
  type VoiceTranscriptionSettings
} from '@memry/contracts/settings-schemas'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  SettingsGroup,
  SettingRow,
  COMPACT_SELECT,
  ACCENT_SWITCH
} from '@/components/settings/settings-primitives'
import {
  InlineProgress,
  LocalModelRow,
  RowError,
  RowNotice,
  StatusIndicator
} from './ai-section-parts'

const QUIET_ACTION =
  'inline-flex items-center gap-1.5 rounded-sm text-xs/4 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50'
const ROW_PRIMARY_ACTION = 'h-7 px-2.5 text-xs/4'

const VOICE_PROVIDER_OPTIONS = [
  { value: 'local', labelKey: 'ai.v2.voice.local' },
  { value: 'openai', labelKey: 'ai.v2.voice.openai' }
] as const satisfies ReadonlyArray<{
  value: VoiceTranscriptionSettings['provider']
  labelKey: string
}>

interface AiOnDeviceTabProps {
  aiEnabled: boolean
  modelStatus: AiModelStatus | null
  isLoadingModel: boolean
  isReindexing: boolean
  reindexProgress: { current: number; total: number; phase: string } | null
  voiceSettings: VoiceTranscriptionSettings
  voiceModelStatus: VoiceModelStatus | null
  isDownloadingVoiceModel: boolean
  voiceModelProgress: { progress: number; phase: string; status?: string } | null
  voiceModelFocusRequestId: number | null
  voiceApiKey: string
  hasVoiceApiKey: boolean
  showVoiceApiKey: boolean
  onLoadModel: () => void
  onReindexEmbeddings: () => void
  onDownloadVoiceModel: (language: string) => void
  onVoiceProviderChange: (provider: 'local' | 'openai') => void
  onVoiceMemoNameModeChange: (mode: VoiceTranscriptionSettings['memoNameMode']) => void
  onVoiceLanguageChange: (language: VoiceTranscriptionLanguage) => void
  onToggleAudioSearch: (enabled: boolean) => void
  onVoiceApiKeyChange: (value: string) => void
  onToggleShowVoiceApiKey: () => void
  onSaveVoiceApiKey: () => void
}

export function AiOnDeviceTab(props: AiOnDeviceTabProps): React.JSX.Element {
  const { t, i18n } = useT('settings')
  const [language, setLanguage] = useState('en')
  const voiceRow = useRef<HTMLDivElement>(null)
  const languageOptions = useMemo(() => {
    const languageNames = new Intl.DisplayNames([i18n.language], { type: 'language' })
    return VOICE_TRANSCRIPTION_LANGUAGES.map((code) => ({
      code,
      label: languageNames.of(code) ?? code
    })).toSorted((a, b) => a.label.localeCompare(b.label, i18n.language))
  }, [i18n.language])

  const {
    modelStatus,
    isLoadingModel,
    isReindexing,
    reindexProgress,
    voiceSettings,
    voiceModelStatus,
    isDownloadingVoiceModel,
    voiceModelProgress,
    voiceModelFocusRequestId
  } = props
  const voicePacks = voiceModelStatus?.packs
  const languages = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.language], { type: 'language' })
    return (voicePacks ?? [])
      .flatMap((pack) =>
        pack.languages.map((code) => ({
          code,
          label: names.of(code) ?? code,
          pack
        }))
      )
      .toSorted((a, b) => a.label.localeCompare(b.label, i18n.language))
  }, [voicePacks, i18n.language])
  const selected = languages.find((option) => option.code === language)
  const busy = isDownloadingVoiceModel || voiceModelStatus?.loading
  useEffect(() => {
    if (voiceModelFocusRequestId !== null) voiceRow.current?.scrollIntoView?.({ block: 'center' })
  }, [voiceModelFocusRequestId])

  return (
    <>
      <SettingsGroup label={t('ai.v2.onDevice.label')} description={t('ai.v2.onDevice.hint')}>
        <div data-testid="embedding-model-row">
          <LocalModelRow
            label={t('ai.v2.embedding.label')}
            modelName={modelStatus?.name || 'EmbeddingGemma 2'}
            hint={t('ai.v2.embedding.hint', {
              dimension: modelStatus?.dimension || 256,
              count: modelStatus?.embeddingCount ?? 0
            })}
            status={
              modelStatus?.loaded ? (
                <StatusIndicator tone="ready" label={t('ai.embedding.loaded')} />
              ) : modelStatus?.loading || isLoadingModel ? (
                <StatusIndicator tone="progress" label={t('ai.embedding.loading')} />
              ) : modelStatus?.downloaded ? (
                <StatusIndicator tone="ready" label={t('ai.voice.status.downloaded')} />
              ) : (
                <StatusIndicator tone="idle" label={t('ai.voice.status.notDownloaded')} />
              )
            }
            action={
              modelStatus?.loaded ? (
                <button
                  type="button"
                  onClick={props.onReindexEmbeddings}
                  disabled={isReindexing || !props.aiEnabled}
                  className={QUIET_ACTION}
                >
                  {isReindexing && (
                    <Loader2
                      aria-hidden="true"
                      className="size-3 animate-spin motion-reduce:animate-none"
                    />
                  )}
                  {t('ai.embedding.rebuildIndex')}
                </button>
              ) : !isLoadingModel ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={props.onLoadModel}
                  className={ROW_PRIMARY_ACTION}
                >
                  {modelStatus?.downloaded
                    ? t('ai.embedding.load')
                    : t('ai.embedding.downloadLoad')}
                </Button>
              ) : null
            }
          />
          {isLoadingModel && reindexProgress && (
            <InlineProgress
              label={
                reindexProgress.phase === 'downloading'
                  ? t('ai.embedding.downloadingModel')
                  : t('ai.embedding.loadingModel')
              }
              value={`${Math.round(reindexProgress.current)}%`}
              percent={reindexProgress.current}
            />
          )}
          {isReindexing &&
            reindexProgress &&
            reindexProgress.phase !== 'downloading' &&
            reindexProgress.phase !== 'loading' && (
              <InlineProgress
                label={
                  reindexProgress.phase === 'scanning'
                    ? t('ai.embedding.scanning')
                    : reindexProgress.phase === 'embedding'
                      ? t('ai.embedding.generating')
                      : t('ai.embedding.complete')
                }
                value={`${reindexProgress.current} / ${reindexProgress.total}`}
                percent={
                  reindexProgress.total > 0
                    ? (reindexProgress.current / reindexProgress.total) * 100
                    : 0
                }
              />
            )}
          {modelStatus?.error && <RowError message={modelStatus.error} />}
        </div>

        <div
          ref={voiceRow}
          data-testid="voice-local-model-row"
          className={cn(voiceModelFocusRequestId !== null && 'settings-focus-heartbeat')}
        >
          <SettingRow label={t('ai.v2.voiceModel.label')} description={t('ai.voice.cacheHint')}>
            <div className="flex items-center gap-2">
              <Select value={language} onValueChange={setLanguage} disabled={busy || !selected}>
                <SelectTrigger aria-label={t('ai.v2.voiceModel.label')} className={COMPACT_SELECT}>
                  <SelectValue>{selected?.label}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {languages.map(({ code, label, pack }) => (
                    <SelectItem key={code} value={code}>
                      {label}
                      {pack.downloaded ? ' · ' + t('ai.voice.status.downloaded') : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {busy ? (
                <StatusIndicator tone="progress" label={t('ai.voice.status.downloading')} />
              ) : selected?.pack.downloaded && !voiceModelStatus?.error ? (
                <StatusIndicator tone="ready" label={t('ai.voice.status.downloaded')} />
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!selected}
                  aria-label={t('ai.voice.download')}
                  onClick={() => props.onDownloadVoiceModel(language)}
                  className={ROW_PRIMARY_ACTION}
                >
                  {t('ai.v2.download')}
                  {selected && ' · ' + Math.ceil(selected.pack.downloadBytes / 1_000_000) + ' MB'}
                </Button>
              )}
            </div>
          </SettingRow>
          {voiceModelProgress && (
            <InlineProgress
              label={voiceModelProgress.status || t('ai.voice.preparing')}
              value={`${Math.round(voiceModelProgress.progress)}%`}
              percent={voiceModelProgress.progress}
            />
          )}
          {voiceModelStatus?.redownload && <RowNotice message={t('ai.voice.redownloadNotice')} />}
          {voiceModelStatus?.error && <RowError message={voiceModelStatus.error} />}
        </div>
      </SettingsGroup>

      <SettingsGroup label={t('ai.v2.voice.group')}>
        <SettingRow
          label={t('ai.v2.voice.transcribeWith')}
          description={t('ai.voice.providerDescription')}
        >
          <div
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- segmented radio group; a fieldset would add default borders and layout
            role="group"
            aria-label={t('ai.v2.voice.transcribeWith')}
            className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5"
          >
            {VOICE_PROVIDER_OPTIONS.map((option) => {
              const isActive = voiceSettings.provider === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => {
                    if (!isActive) props.onVoiceProviderChange(option.value)
                  }}
                  className={cn(
                    'rounded-[5px] px-2.5 py-0.5 text-xs/4 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    isActive
                      ? 'bg-card text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t(option.labelKey)}
                </button>
              )
            })}
          </div>
        </SettingRow>

        <SettingRow
          label={t('ai.v2.voice.nameBy')}
          description={t('ai.voice.memoNameModeDescription')}
        >
          <Select
            value={voiceSettings.memoNameMode}
            onValueChange={(value) =>
              props.onVoiceMemoNameModeChange(
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
                value as VoiceTranscriptionSettings['memoNameMode']
              )
            }
          >
            <SelectTrigger aria-label={t('ai.v2.voice.nameBy')} className={COMPACT_SELECT}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="transcript">{t('ai.voice.naming.transcript')}</SelectItem>
              <SelectItem value="timestamp">{t('ai.voice.naming.timestamp')}</SelectItem>
              <SelectItem value="none">{t('ai.voice.naming.none')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>

        {voiceSettings.provider === 'openai' && (
          <SettingRow
            label={t('ai.voice.language')}
            description={t('ai.voice.languageDescription')}
          >
            <Select
              value={voiceSettings.language ?? ''}
              onValueChange={(value) =>
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
                props.onVoiceLanguageChange(value as VoiceTranscriptionLanguage)
              }
            >
              <SelectTrigger className={COMPACT_SELECT} aria-label={t('ai.voice.language')}>
                <SelectValue placeholder={t('ai.voice.languageDefault')} />
              </SelectTrigger>
              <SelectContent>
                {languageOptions.map(({ code, label }) => (
                  <SelectItem key={code} value={code}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
        )}

        <SettingRow
          label={t('ai.voice.audioSearch')}
          description={t('ai.voice.audioSearchDescription')}
        >
          <Switch
            checked={voiceSettings.audioSearch !== false}
            onCheckedChange={props.onToggleAudioSearch}
            className={ACCENT_SWITCH}
            aria-label={t('ai.voice.audioSearch')}
          />
        </SettingRow>

        {voiceSettings.provider === 'openai' && (
          <SettingRow label={t('ai.voice.apiKey')} description={t('ai.voice.apiKeyDescription')}>
            <div className="flex items-center gap-2">
              <StatusIndicator
                tone={props.hasVoiceApiKey ? 'ready' : 'idle'}
                label={
                  props.hasVoiceApiKey ? t('ai.v2.voice.keySaved') : t('ai.v2.voice.keyNotSet')
                }
                title={props.hasVoiceApiKey ? t('ai.voice.keySaved') : undefined}
              />
              <Input
                type={props.showVoiceApiKey ? 'text' : 'password'}
                aria-label={t('ai.voice.apiKey')}
                value={props.voiceApiKey}
                onChange={(event) => props.onVoiceApiKeyChange(event.target.value)}
                placeholder={
                  props.hasVoiceApiKey ? t('ai.voice.replaceKey') : t('ai.voice.enterKey')
                }
                className="h-7 w-44 font-mono text-xs/4"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={props.showVoiceApiKey ? t('ai.hideApiKey') : t('ai.showApiKey')}
                onClick={props.onToggleShowVoiceApiKey}
                className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
              >
                {props.showVoiceApiKey ? (
                  <EyeOff aria-hidden="true" className="w-3.5 h-3.5" />
                ) : (
                  <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                )}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={props.onSaveVoiceApiKey}
                disabled={!props.voiceApiKey.trim()}
                className={ROW_PRIMARY_ACTION}
              >
                {t('ai.voice.saveKey')}
              </Button>
            </div>
          </SettingRow>
        )}
      </SettingsGroup>
    </>
  )
}
