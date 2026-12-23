import { useState, useCallback, useEffect, useId, useMemo } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Loader2, Eye, EyeOff } from '@/lib/icons'
import { toast } from 'sonner'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { cn } from '@/lib/utils'
import { AI_INLINE_SETTINGS_DEFAULTS } from '@memry/contracts/ai-inline-channels'
import {
  commands,
  type AgentLocalProviderSettings,
  type InlineAiSettings as AIInlineSettings
} from '../../../../generated/bindings'
import {
  SettingsGroup,
  SettingRow,
  ACCENT_SWITCH,
  COMPACT_SELECT,
  SETTINGS_GROUP_LABEL
} from '@/components/settings/settings-primitives'
import {
  INLINE_BASE_URL_DEFAULTS,
  INLINE_MODEL_PRESETS,
  localProviderToInlinePatch,
  mergeInlineModelChoices,
  parseInlineEndpoint
} from './ai-inline-models'

const log = createLogger('Page:Settings:AIInline')

const QUIET_ACTION =
  'inline-flex items-center gap-1.5 rounded-sm text-xs/4 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50'

const PROVIDER_LABEL_KEYS: Record<AIInlineSettings['provider'], string> = {
  ollama: 'ai.inline.providers.ollama',
  openai: 'ai.inline.providers.openai',
  anthropic: 'ai.inline.providers.anthropic',
  google: 'ai.inline.providers.google',
  custom: 'ai.inline.providers.custom'
}

const PROVIDER_OPTIONS = [
  { value: 'ollama', labelKey: PROVIDER_LABEL_KEYS.ollama },
  { value: 'openai', labelKey: PROVIDER_LABEL_KEYS.openai },
  { value: 'anthropic', labelKey: PROVIDER_LABEL_KEYS.anthropic },
  { value: 'google', labelKey: PROVIDER_LABEL_KEYS.google },
  { value: 'custom', labelKey: PROVIDER_LABEL_KEYS.custom }
] as const

/**
 * Live model catalogue of the active Inline AI provider (Ollama, OpenAI,
 * Anthropic, Google, or a custom OpenAI-compatible endpoint). Probes only when
 * `shouldProbe` is true (loaded, enabled, and credentials/URL present) and
 * falls back to built-in frontier presets whenever unreachable or empty.
 * Also reports reachability so Ollama does not need a second mount-time probe.
 */
function useEndpointModels(
  provider: AIInlineSettings['provider'],
  shouldProbe: boolean,
  probeKey: string
): { models: string[] | null; reached: boolean | null } {
  const key = `${provider}:${probeKey}`
  const [listed, setListed] = useState<{
    key: string
    models: string[] | null
    reached: boolean
  } | null>(null)

  useEffect(() => {
    if (!shouldProbe) return undefined
    let cancelled = false
    void (async () => {
      try {
        const models = await commands.aiInlineListModels()
        // The provider or endpoint may have changed while the probe was in
        // flight, in which case this late answer describes the old one.
        if (cancelled) return
        setListed({ key, models: models.length ? models : null, reached: true })
      } catch (error) {
        log.warn('Inline AI model list probe failed:', error)
        if (!cancelled) setListed({ key, models: null, reached: false })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [shouldProbe, key])

  if (!shouldProbe || listed?.key !== key) return { models: null, reached: null }
  return { models: listed.models, reached: listed.reached }
}

interface AIInlineSettingsProps {
  /** Configured Agent Local Model server, offered as a one-click sync source. */
  localProvider?: AgentLocalProviderSettings | null
}

export function AIInlineSettings({
  localProvider = null
}: AIInlineSettingsProps = {}): React.JSX.Element {
  const { t } = useT('settings')
  const [settings, setSettings] = useState<AIInlineSettings>(AI_INLINE_SETTINGS_DEFAULTS)
  // Rust's last answer: a field that differs from it holds an unsaved edit.
  const [saved, setSaved] = useState<AIInlineSettings>(AI_INLINE_SETTINGS_DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [isTesting, setIsTesting] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)
  const [testedConnected, setTestedConnected] = useState<boolean | null>(null)
  const [endpointRevision, setEndpointRevision] = useState(0)
  // Cloud providers (`openai`, `anthropic`, `google`) read the OS keychain inside
  // `aiInlineListModels()`. Keep them lazy until the user opens the model dropdown,
  // saves a key, or passes Test so opening Settings with a locked keychain never
  // triggers an unsolicited keychain prompt.
  const [cloudProbeRequested, setCloudProbeRequested] = useState(false)
  const modelListId = useId()

  useEffect(() => {
    let cancelled = false
    async function load(): Promise<void> {
      try {
        const result = await commands.aiInlineGetSettings()
        if (cancelled) return
        setSettings(result)
        setSaved(result)
      } catch (error) {
        log.error('Failed to load AI inline settings:', error)
        if (!cancelled) toast.error(extractErrorMessage(error, t('ai.inline.updateFailed')))
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [t])

  // Query live `/models` immediately for Ollama and valid custom endpoints.
  // Cloud providers (`openai`, `anthropic`, `google`) probe once requested (when
  // opening the Model picker, saving a key, or passing Test) so opening Settings
  // with a locked OS keychain never triggers an unsolicited keychain unlock.
  const isCloudProvider =
    saved.provider === 'openai' || saved.provider === 'anthropic' || saved.provider === 'google'
  const canProbeModels =
    !isLoading &&
    saved.enabled &&
    (saved.provider === 'ollama' ||
      (saved.provider === 'custom' && parseInlineEndpoint(saved.baseUrl) !== null) ||
      (isCloudProvider && saved.apiKey.length > 0 && cloudProbeRequested))

  const { models: endpointModels, reached: endpointReached } = useEndpointModels(
    saved.provider,
    canProbeModels,
    `${endpointRevision}:${saved.baseUrl}:${saved.apiKey.length > 0 ? '1' : '0'}`
  )
  const connected =
    testedConnected !== null
      ? testedConnected
      : saved.provider === 'ollama' && endpointReached === true

  const updateSetting = useCallback(
    async (updates: Partial<AIInlineSettings>): Promise<boolean> => {
      try {
        // Rust answers with the key masked: the typed key does not stay in renderer state.
        const result = await commands.aiInlineSetSettings(updates)
        setSettings(result)
        setSaved(result)
        setTestedConnected(null)
        if ('provider' in updates) {
          setCloudProbeRequested(false)
        } else if ('apiKey' in updates && result.apiKey.length > 0) {
          setCloudProbeRequested(true)
        }
        if ('baseUrl' in updates || 'apiKey' in updates || 'provider' in updates) {
          setEndpointRevision((n) => n + 1)
        }
        return true
      } catch (error) {
        // A refused key leaves the field on what Rust holds, never on the typed key.
        if ('apiKey' in updates) setSettings((prev) => ({ ...prev, apiKey: saved.apiKey }))
        toast.error(extractErrorMessage(error, t('ai.inline.updateFailed')))
        return false
      }
    },
    [saved.apiKey, t]
  )

  const handleToggleEnabled = useCallback(
    async (enabled: boolean) => {
      if (await updateSetting({ enabled })) {
        toast.success(enabled ? t('ai.inline.enabled') : t('ai.inline.disabled'))
      }
    },
    [updateSetting, t]
  )

  const handleProviderChange = useCallback(
    async (provider: AIInlineSettings['provider']) => {
      const defaultModel = INLINE_MODEL_PRESETS[provider]?.[0] ?? ''
      const baseUrl = INLINE_BASE_URL_DEFAULTS[provider] ?? ''
      await updateSetting({ provider, model: defaultModel, baseUrl })
    },
    [updateSetting]
  )

  const handleTestConnection = useCallback(async () => {
    setIsTesting(true)
    try {
      const result = await commands.aiInlineTestConnection()
      setTestedConnected(result.ok)
      if (result.ok) {
        setCloudProbeRequested(true)
        setEndpointRevision((n) => n + 1)
        // A custom endpoint is named by its host, the one name the user typed.
        const provider =
          settings.provider === 'custom'
            ? parseInlineEndpoint(settings.baseUrl)?.host || t(PROVIDER_LABEL_KEYS.custom)
            : t(PROVIDER_LABEL_KEYS[settings.provider])
        toast.success(t('ai.inline.connectedProvider', { provider }))
      } else {
        toast.error(result.detail ?? t('ai.inline.connectFailed'))
      }
    } catch (error) {
      toast.error(extractErrorMessage(error, t('ai.inline.testFailed')))
    } finally {
      setIsTesting(false)
    }
  }, [settings.provider, settings.baseUrl, t])

  const localPatch = useMemo(() => localProviderToInlinePatch(localProvider), [localProvider])
  const canApplyLocalModel =
    localPatch !== null &&
    (settings.provider !== localPatch.provider ||
      settings.baseUrl.trim() !== localPatch.baseUrl ||
      settings.model.trim() !== localPatch.model)

  const handleUseLocalModel = useCallback(async () => {
    if (!localPatch) return
    if (await updateSetting(localPatch)) {
      toast.success(
        localProvider?.apiKeyConfigured && localPatch.provider === 'custom'
          ? t('ai.inline.useLocalModelApiKeyHint')
          : t('ai.inline.useLocalModelApplied')
      )
    }
  }, [localPatch, localProvider?.apiKeyConfigured, t, updateSetting])

  if (isLoading) {
    return (
      <div className="pb-9">
        <h4 className={SETTINGS_GROUP_LABEL}>{t('ai.v2.inline.group')}</h4>
        <p className="text-xs/4 text-muted-foreground">{t('ai.inline.loading')}</p>
      </div>
    )
  }

  const isCustom = settings.provider === 'custom'
  const hasUrlRow = settings.provider === 'ollama' || isCustom
  const needsApiKey = settings.provider !== 'ollama' && !isCustom
  // Rust keeps a custom key under the origin of its URL (#4451): without one there is no key.
  const keyWaitsForUrl = isCustom && !parseInlineEndpoint(settings.baseUrl)
  // A key and the URL it was typed for go to Rust together, so the key lands under that URL.
  // An unedited key is never sent: its empty or masked value would delete or keep the key of
  // the origin the URL now names.
  const unsavedUrl = settings.baseUrl !== saved.baseUrl ? { baseUrl: settings.baseUrl } : {}
  const unsavedKey = settings.apiKey !== saved.apiKey ? { apiKey: settings.apiKey } : {}
  const saveKeyEdits = (): void => {
    const edits = { ...unsavedUrl, ...unsavedKey }
    if (Object.keys(edits).length > 0) void updateSetting(edits)
  }
  const models = mergeInlineModelChoices(settings.provider, settings.model, endpointModels)

  const connectionControls = (
    <>
      <span className="inline-flex w-24 items-center gap-1.5 text-xs/4 text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            connected ? 'bg-emerald-500' : 'border border-muted-foreground/60'
          )}
        />
        <span className="sr-only">{t('ai.inline.connection')}</span>
        {connected ? t('ai.v2.connected') : t('ai.inline.notConnected')}
      </span>
      <button
        type="button"
        onClick={() => void handleTestConnection()}
        disabled={isTesting || (needsApiKey && !settings.apiKey) || (isCustom && !settings.baseUrl)}
        className={QUIET_ACTION}
      >
        {isTesting && (
          <Loader2 aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
        )}
        {t('ai.inline.test')}
      </button>
    </>
  )

  return (
    <SettingsGroup label={t('ai.v2.inline.group')}>
      <SettingRow label={t('ai.v2.inline.enabled')} description={t('ai.inline.enableDescription')}>
        <Switch
          checked={settings.enabled}
          onCheckedChange={(...args) => void handleToggleEnabled(...args)}
          className={ACCENT_SWITCH}
        />
      </SettingRow>

      {settings.enabled && (
        <SettingRow label={t('ai.inline.model')} description={t('ai.inline.modelDescription')}>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {canApplyLocalModel && (
              <button
                type="button"
                onClick={() => void handleUseLocalModel()}
                className={QUIET_ACTION}
              >
                {t('ai.inline.useLocalModel')}
              </button>
            )}
            <Select
              value={settings.provider}
              onValueChange={(value) =>
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
                void handleProviderChange(value as AIInlineSettings['provider'])
              }
            >
              <SelectTrigger aria-label={t('ai.inline.provider')} className={COMPACT_SELECT}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDER_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {t(opt.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isCustom ? (
              <>
                <Input
                  aria-label={t('ai.inline.model')}
                  list={modelListId}
                  value={settings.model}
                  onChange={(e) => setSettings((prev) => ({ ...prev, model: e.target.value }))}
                  onBlur={() => void updateSetting({ model: settings.model.trim() })}
                  placeholder={t('ai.inline.customModelPlaceholder')}
                  className="h-7 w-52 font-mono text-xs/4"
                />
                <datalist id={modelListId}>
                  {models.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </datalist>
              </>
            ) : (
              <Select
                value={settings.model}
                onValueChange={(model) => void updateSetting({ model })}
                onOpenChange={(open) => {
                  if (open && isCloudProvider && saved.apiKey.length > 0) {
                    setCloudProbeRequested(true)
                  }
                }}
              >
                <SelectTrigger
                  aria-label={t('ai.inline.model')}
                  className={cn(COMPACT_SELECT, 'font-mono')}
                >
                  <SelectValue placeholder={t('ai.inline.selectModel')} />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {models.map((model) => (
                    <SelectItem key={model} value={model} className="font-mono">
                      {model}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </SettingRow>
      )}

      {settings.enabled && settings.provider !== 'ollama' && (
        <SettingRow
          label={t('ai.inline.apiKey')}
          description={t('ai.inline.apiKeyKeychainDescription')}
        >
          <div className="flex items-center gap-2">
            <Input
              type={showApiKey ? 'text' : 'password'}
              value={settings.apiKey}
              disabled={keyWaitsForUrl}
              onChange={(e) => setSettings((prev) => ({ ...prev, apiKey: e.target.value }))}
              onBlur={saveKeyEdits}
              placeholder={
                isCustom
                  ? t('ai.inline.customApiKeyPlaceholder')
                  : t('ai.inline.apiKeyPlaceholder', {
                      provider: t(PROVIDER_LABEL_KEYS[settings.provider])
                    })
              }
              className="h-7 w-44 font-mono text-xs/4"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={showApiKey ? t('ai.hideApiKey') : t('ai.showApiKey')}
              onClick={() => setShowApiKey((v) => !v)}
              className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            >
              {showApiKey ? (
                <EyeOff aria-hidden="true" className="w-3.5 h-3.5" />
              ) : (
                <Eye aria-hidden="true" className="w-3.5 h-3.5" />
              )}
            </Button>
            {!hasUrlRow && connectionControls}
          </div>
        </SettingRow>
      )}

      {settings.enabled && hasUrlRow && (
        <SettingRow
          label={isCustom ? t('ai.inline.customUrl') : t('ai.inline.ollamaUrl')}
          description={
            isCustom ? t('ai.inline.customUrlDescription') : t('ai.inline.ollamaUrlDescription')
          }
        >
          <div className="flex items-center gap-2">
            <Input
              value={settings.baseUrl}
              onChange={(e) => setSettings((prev) => ({ ...prev, baseUrl: e.target.value }))}
              onBlur={() => void updateSetting({ baseUrl: settings.baseUrl })}
              placeholder={
                isCustom
                  ? t('ai.inline.customUrlPlaceholder')
                  : t('phaseF.pagesSettingsAiInlineSection.httpLocalhost11434V1')
              }
              className="h-7 w-52 font-mono text-xs/4"
            />
            {connectionControls}
          </div>
        </SettingRow>
      )}
    </SettingsGroup>
  )
}
