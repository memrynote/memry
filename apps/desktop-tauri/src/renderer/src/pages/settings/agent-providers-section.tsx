import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentAccessMode,
  AgentBackendStatus,
  AgentCliBackendId,
  AgentPreferences,
  AgentPreferencesUpdate,
  AgentToolApprovalMode,
  BackendStatusesResponse
} from '@memry/contracts/ipc-agent'
import { isInPageReviewTool } from '@memry/contracts/ipc-agent'
import type { FoldAgentChoice } from '@memry/contracts/note-fold'
import { useT } from '@memry/i18n/renderer'
import { toast } from 'sonner'

import {
  commands,
  type AgentLocalProviderPreset,
  type AgentLocalProviderProbeResult,
  type AgentLocalProviderSettings,
  type AgentLocalThinking
} from '../../../../generated/bindings'

import {
  persistAgentModelPreference,
  readAgentModelPreference
} from '@/agent-chat/agent-model-preference'
import { invokeWhenAgentReady } from '@/agent-chat/agent-runtime-ready'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  ACCENT_SWITCH,
  COMPACT_SELECT,
  SettingsGroup,
  SettingsHeader,
  SettingRow
} from '@/components/settings/settings-primitives'
import { ChevronRight } from '@/lib/icons'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { trackTelemetry } from '@/lib/telemetry'
import { cn } from '@/lib/utils'
import {
  AgentMemoryGroup,
  FieldRow,
  QUIET_ACTION,
  STATUS_TEXT_CLASS,
  SegmentedControl,
  StatusDot,
  cliStatusTone,
  type StatusTone
} from './agent-providers-parts'

const log = createLogger('Page:Settings:AgentProviders')

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** One row per CLI backend; the rows differ only in their labels. */
const CLI_AGENT_ROWS: Array<{ backend: AgentCliBackendId; key: string }> = [
  { backend: 'claude_cli', key: 'claude' },
  { backend: 'codex_cli', key: 'codex' },
  { backend: 'antigravity_cli', key: 'antigravity' }
]

/** Product brand names (not translated); `local_openai_compatible` uses i18n. */
const CLI_AGENT_LABELS: Record<AgentCliBackendId, string> = {
  claude_cli: 'Claude',
  codex_cli: 'Codex',
  antigravity_cli: 'Antigravity'
}

function defaultAgentLabel(id: FoldAgentChoice, t: Translate): string {
  if (id === 'auto') return t('agentProviders.defaultAgent.auto')
  if (id === 'local_openai_compatible') return t('agentProviders.v2.localModel.label')
  return CLI_AGENT_LABELS[id]
}

function cliStatusText(cli: AgentBackendStatus | undefined, t: Translate): string {
  if (!cli) return t('agentProviders.cliAgents.status.notDetected')
  // The agent runtime is down for the whole session (vault key unavailable);
  // the CLI was never probed, so "Not detected" would be a guess \u2014 and a wrong
  // one whenever the CLI is in fact installed.
  if (cli.reason === 'agent_unavailable') {
    return t('agentProviders.cliAgents.status.runtimeUnavailable')
  }
  if (cli.available) {
    return cli.version
      ? t('agentProviders.cliAgents.status.detected', { version: cli.version })
      : t('agentProviders.cliAgents.status.detectedNoVersion')
  }
  if (cli.version && cli.minimumRequired) {
    return t('agentProviders.cliAgents.status.belowMinimum', {
      version: cli.version,
      minimum: cli.minimumRequired
    })
  }
  return t('agentProviders.cliAgents.status.notDetected')
}

const PRESET_DEFAULTS: Record<Exclude<AgentLocalProviderPreset, 'custom'>, string> = {
  ollama: 'http://localhost:11434/v1',
  lm_studio: 'http://localhost:1234/v1',
  llama_cpp: 'http://127.0.0.1:8080/v1'
}

interface AgentProvidersSectionProps {
  embedded?: boolean
  defaultAgent?: FoldAgentChoice
  onDefaultAgentSaved?: (agent: FoldAgentChoice) => void
  onLocalProviderChange?: (settings: AgentLocalProviderSettings) => void
  /** Rendered directly below Agent runtimes (Inline editing in the unified Providers tab). */
  inlineSlot?: React.ReactNode
}

export function AgentProvidersSection({
  embedded = false,
  defaultAgent,
  onDefaultAgentSaved,
  onLocalProviderChange,
  inlineSlot
}: AgentProvidersSectionProps = {}): React.JSX.Element | null {
  const { t } = useT('settings')
  const [settings, setSettings] = useState<AgentLocalProviderSettings | null>(null)
  const [preferences, setPreferences] = useState<AgentPreferences | null>(null)
  const [backendStatuses, setBackendStatuses] = useState<BackendStatusesResponse | null>(null)
  const [standaloneDefaultAgent, setStandaloneDefaultAgent] = useState<FoldAgentChoice>('auto')
  const [apiKey, setApiKey] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [status, setStatus] = useState<AgentLocalProviderProbeResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [alwaysAllowed, setAlwaysAllowed] = useState<string[]>([])
  const [preferencesSaveFailed, setPreferencesSaveFailed] = useState(false)

  const currentDefaultAgent = defaultAgent ?? standaloneDefaultAgent
  const onLocalProviderChangeRef = useRef(onLocalProviderChange)
  useEffect(() => {
    onLocalProviderChangeRef.current = onLocalProviderChange
  }, [onLocalProviderChange])

  useEffect(() => {
    let cancelled = false
    void Promise.all([commands.agentGetLocalProviderSettings(), commands.agentGetPreferences()])
      .then(([nextSettings, nextPreferences]) => {
        if (cancelled) return
        setSettings(nextSettings)
        setPreferences(nextPreferences)
        onLocalProviderChangeRef.current?.(nextSettings)
      })
      .catch((error: unknown) => {
        log.error('Failed to load agent provider settings', error)
      })
    // The agent runtime starts lazily and rejects with runtimeStarting until it
    // is up; retry through that window. If it never answers, the rows keep
    // their no-status fallback and the next visit re-reads it.
    void invokeWhenAgentReady(() => commands.agentGetBackendStatuses())
      .then((statuses) => {
        if (!cancelled) setBackendStatuses(statuses)
      })
      .catch((error: unknown) => {
        log.warn('Failed to detect agent CLI statuses', error)
      })
    // A standing approval the user cannot find is a standing approval they
    // cannot take back, so this list is not optional chrome.
    void commands
      .agentGetToolGrants()
      .then((grants) => {
        if (!cancelled) setAlwaysAllowed(grants.tools)
      })
      .catch((error: unknown) => {
        log.warn('Failed to read always-allowed tool grants', error)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (defaultAgent !== undefined || typeof window.api?.settings?.getAISettings !== 'function') {
      return undefined
    }
    let cancelled = false
    void window.api.settings
      .getAISettings()
      .then((ai) => {
        if (!cancelled && ai?.summarizeAgent) {
          setStandaloneDefaultAgent(ai.summarizeAgent)
        }
      })
      .catch((error: unknown) => {
        log.warn('Failed to read default agent setting', error)
      })
    return () => {
      cancelled = true
    }
  }, [defaultAgent])

  // Auto-save edits (debounced), then re-check the connection and surface any error inline.
  useEffect(() => {
    if (!dirty || !settings) return undefined
    let cancelled = false
    const handle = setTimeout(() => {
      void (async () => {
        setBusy('save')
        try {
          const saved = await commands.agentSetLocalProviderSettings({
            preset: settings.preset,
            baseUrl: settings.baseUrl,
            model: settings.model,
            allowNonLoopback: settings.allowNonLoopback,
            thinking: settings.thinking,
            apiKey: apiKey || undefined
          })
          if (cancelled) return
          setSettings(saved)
          onLocalProviderChangeRef.current?.(saved)
          setDirty(false)
          const probe = await commands.agentTestLocalProvider()
          if (!cancelled) setStatus(probe)
        } catch (error) {
          log.error('Failed to save local provider settings', error)
          if (!cancelled) {
            setDirty(false)
            toast.error(extractErrorMessage(error, t('agentProviders.v2.localModel.saveFailed')))
          }
        } finally {
          if (!cancelled) setBusy(null)
        }
      })()
    }, 600)
    return () => {
      cancelled = true
      clearTimeout(handle)
    }
  }, [dirty, settings, apiKey, t])

  const nonLoopback = useMemo(() => {
    if (!settings) return false
    try {
      const host = new URL(settings.baseUrl).hostname
      return !['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
    } catch {
      return false
    }
  }, [settings])

  const updateSetting = useCallback(
    <K extends keyof AgentLocalProviderSettings>(key: K, value: AgentLocalProviderSettings[K]) => {
      setSettings((current) => (current ? { ...current, [key]: value } : current))
      setDirty(true)
    },
    []
  )

  const changePreset = useCallback((preset: AgentLocalProviderPreset) => {
    setSettings((current) => {
      if (!current) return current
      const baseUrl = preset === 'custom' ? current.baseUrl : PRESET_DEFAULTS[preset]
      return { ...current, preset, baseUrl }
    })
    setDirty(true)
    void trackTelemetry('setting_changed', {
      surface: 'settings',
      action: 'changed',
      objectType: 'agent_local_provider_preset',
      dimensions: { value: preset }
    })
  }, [])

  const updateApiKey = useCallback((value: string) => {
    setApiKey(value)
    setDirty(true)
  }, [])

  const changeDefaultAgent = useCallback(
    async (next: FoldAgentChoice) => {
      try {
        if (typeof window.api?.settings?.setAISettings === 'function') {
          const result = await window.api.settings.setAISettings({ summarizeAgent: next })
          if (!result.success) {
            toast.error(
              extractErrorMessage(result.error, t('agentProviders.defaultAgent.saveError'))
            )
            return
          }
        }
        setStandaloneDefaultAgent(next)
        onDefaultAgentSaved?.(next)
        // Mirror an explicit provider choice into Agent Chat's device-local default so new chats
        // and long-note summaries share one default agent instead of drifting apart.
        if (next !== 'auto') {
          const existing = readAgentModelPreference()
          persistAgentModelPreference({
            provider: next,
            models: existing?.models ?? {},
            efforts: existing?.efforts,
            ...(existing?.localModel !== undefined ? { localModel: existing.localModel } : {})
          })
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('agentProviders.defaultAgent.saveError')))
      }
    },
    [onDefaultAgentSaved, t]
  )

  /**
   * Shows the picked mode at once, as Electron does. On a failed save it re-reads the stored
   * mode, because the agent gate enforces that one: a mode on screen that was never saved could
   * read Ask while writes run without approval. Departure from Electron, which keeps the unsaved
   * mode on screen (apps/desktop agent-providers-section.tsx:194-221).
   */
  const savePreferences = useCallback(
    async (update: AgentPreferencesUpdate, before: AgentPreferences): Promise<boolean> => {
      setPreferences({ ...before, ...update })
      setPreferencesSaveFailed(false)
      try {
        setPreferences(await commands.agentSetPreferences(update))
        return true
      } catch (error) {
        log.error('agent preferences save failed', error)
        setPreferencesSaveFailed(true)
        // The pre-click modes are the last ones read from or saved to the store.
        setPreferences(await commands.agentGetPreferences().catch(() => before))
        return false
      }
    },
    []
  )

  const changeToolApprovalMode = async (toolApprovalMode: AgentToolApprovalMode) => {
    if (!preferences || !(await savePreferences({ toolApprovalMode }, preferences))) return
    // Security-relevant preference: enum value only, never free text.
    void trackTelemetry('setting_changed', {
      surface: 'settings',
      action: 'changed',
      objectType: 'agent_tool_approval_mode',
      dimensions: { value: toolApprovalMode }
    })
  }

  const revokeAlwaysAllowed = useCallback(async (toolName: string) => {
    await commands.agentEditTrustList({ remove: [toolName], scope: 'vault' })
    const grants = await commands.agentGetToolGrants()
    setAlwaysAllowed(grants.tools)
    void trackTelemetry('setting_changed', {
      surface: 'settings',
      action: 'changed',
      objectType: 'agent_tool_grant_revoked'
    })
  }, [])

  const changeAccessMode = async (accessMode: AgentAccessMode) => {
    if (!preferences || !(await savePreferences({ accessMode }, preferences))) return
    void trackTelemetry('setting_changed', {
      surface: 'settings',
      action: 'changed',
      objectType: 'agent_access_mode',
      dimensions: { value: accessMode }
    })
  }

  const loadModels = useCallback(async () => {
    setBusy('models')
    try {
      const result = await commands.agentListLocalModels()
      setModels(result.models)
    } finally {
      setBusy(null)
    }
  }, [])

  const testConnection = useCallback(async () => {
    setBusy('test')
    try {
      setStatus(await commands.agentTestLocalProvider())
    } finally {
      setBusy(null)
    }
  }, [])

  const connectionError =
    status && (!status.connected || !status.modelAvailable) ? status.detail : null

  if (!settings || !preferences) return null

  const detectedAgents: Array<Exclude<FoldAgentChoice, 'auto'>> = [
    ...CLI_AGENT_ROWS.filter((row) => backendStatuses?.[row.backend]?.available === true).map(
      (row) => row.backend
    ),
    ...(settings.model.trim().length > 0 || backendStatuses?.local_openai_compatible?.available
      ? (['local_openai_compatible'] as const)
      : [])
  ]
  const defaultAgentOptions: FoldAgentChoice[] = [
    'auto',
    ...detectedAgents,
    ...(currentDefaultAgent !== 'auto' && !detectedAgents.includes(currentDefaultAgent)
      ? [currentDefaultAgent]
      : [])
  ]

  const localStatus: { tone: StatusTone; text: string } =
    busy === 'save' || busy === 'test'
      ? { tone: 'pending', text: t('agentProviders.status.checking') }
      : connectionError
        ? { tone: 'warning', text: t('agentProviders.status.disconnected') }
        : status
          ? { tone: 'ready', text: t('agentProviders.status.connected') }
          : { tone: 'off', text: t('agentProviders.v2.localModel.notChecked') }

  return (
    <div>
      {!embedded && (
        <SettingsHeader
          title={t('agentProviders.header.title')}
          subtitle={t('agentProviders.header.subtitle')}
        />
      )}

      <SettingsGroup
        label={t('agentProviders.v2.runtimes.group')}
        description={t('agentProviders.v2.runtimes.hint')}
      >
        <SettingRow
          label={t('agentProviders.defaultAgent.label')}
          description={t('agentProviders.defaultAgent.description')}
        >
          <Select
            value={currentDefaultAgent}
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
            onValueChange={(value) => void changeDefaultAgent(value as FoldAgentChoice)}
          >
            <SelectTrigger
              className={COMPACT_SELECT}
              aria-label={t('agentProviders.defaultAgent.label')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {defaultAgentOptions.map((id) => (
                <SelectItem key={id} value={id}>
                  {defaultAgentLabel(id, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        {CLI_AGENT_ROWS.map((row) => {
          const cli = backendStatuses?.[row.backend]
          const tone = cliStatusTone(cli)
          const statusText = cliStatusText(cli, t)
          return (
            <div
              key={row.backend}
              className="flex min-h-11 items-center justify-between gap-4 py-2.5"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <StatusDot tone={tone} />
                  <span className="text-[13px]/4 text-foreground">
                    {t(`agentProviders.cliAgents.${row.key}.label`)}
                  </span>
                </div>
                {tone === 'off' && (
                  <span className="ps-3.5 text-xs/4 text-muted-foreground">
                    {t(`agentProviders.cliAgents.${row.key}.description`)}
                  </span>
                )}
              </div>
              <span
                title={statusText}
                className={cn('w-56 shrink-0 truncate text-end text-xs/4', STATUS_TEXT_CLASS[tone])}
              >
                {statusText}
              </span>
            </div>
          )
        })}
        <Collapsible>
          <CollapsibleTrigger className="group flex min-h-14 w-full items-center justify-between gap-4 rounded-sm py-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <StatusDot tone={localStatus.tone} />
                <span className="text-[13px]/4 text-foreground">
                  {t('agentProviders.v2.localModel.label')}
                </span>
              </div>
              <span className="ps-3.5 text-xs/4 text-muted-foreground">
                {t('agentProviders.v2.localModel.hint')}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className={cn('text-xs/4', STATUS_TEXT_CLASS[localStatus.tone])}>
                {localStatus.text}
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 rtl:rotate-180 rtl:group-data-[state=open]:rotate-90"
              />
            </div>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="flex flex-col pb-2 ps-3.5">
              <FieldRow label={t('agentProviders.fields.preset.label')}>
                <SegmentedControl<AgentLocalProviderPreset>
                  label={t('agentProviders.fields.preset.label')}
                  value={settings.preset}
                  onChange={changePreset}
                  options={[
                    { value: 'ollama', label: t('agentProviders.presets.ollama') },
                    { value: 'lm_studio', label: t('agentProviders.presets.lmStudio') },
                    { value: 'llama_cpp', label: t('agentProviders.presets.llamaCpp') },
                    { value: 'custom', label: t('agentProviders.presets.custom') }
                  ]}
                />
              </FieldRow>
              <FieldRow
                label={t('agentProviders.fields.baseUrl.label')}
                hint={t('agentProviders.fields.baseUrl.description')}
              >
                <Input
                  aria-label={t('agentProviders.fields.baseUrl.label')}
                  value={settings.baseUrl}
                  onChange={(event) => updateSetting('baseUrl', event.target.value)}
                  className="h-7 w-64 font-mono text-xs"
                />
              </FieldRow>
              {nonLoopback && (
                <FieldRow
                  label={t('agentProviders.fields.allowNonLoopback.label')}
                  hint={t('agentProviders.fields.allowNonLoopback.description')}
                >
                  <Switch
                    aria-label={t('agentProviders.fields.allowNonLoopback.label')}
                    checked={settings.allowNonLoopback}
                    onCheckedChange={(checked) => updateSetting('allowNonLoopback', checked)}
                    className={ACCENT_SWITCH}
                  />
                </FieldRow>
              )}
              <FieldRow
                label={t('agentProviders.fields.model.label')}
                hint={t('agentProviders.fields.model.description')}
              >
                <button
                  type="button"
                  className={QUIET_ACTION}
                  onClick={() => void loadModels()}
                  disabled={busy === 'models'}
                >
                  {t('agentProviders.v2.localModel.fetchModels')}
                </button>
                <Input
                  aria-label={t('agentProviders.fields.model.label')}
                  value={settings.model}
                  onChange={(event) => updateSetting('model', event.target.value)}
                  className="h-7 w-48 font-mono text-xs"
                />
              </FieldRow>
              {models.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1 pb-2">
                  {models.map((model) => (
                    <button
                      key={model}
                      type="button"
                      onClick={() => updateSetting('model', model)}
                      className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs/4 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {model}
                    </button>
                  ))}
                </div>
              )}
              <FieldRow
                label={t('agentProviders.fields.apiKey.label')}
                hint={
                  settings.apiKeyConfigured
                    ? t('agentProviders.fields.apiKey.configured')
                    : t('agentProviders.fields.apiKey.description')
                }
              >
                <Input
                  aria-label={t('agentProviders.fields.apiKey.label')}
                  value={apiKey}
                  type="password"
                  placeholder={t('agentProviders.v2.localModel.optional')}
                  onChange={(event) => updateApiKey(event.target.value)}
                  className="h-7 w-48 font-mono text-xs"
                />
              </FieldRow>
              {settings.preset !== 'ollama' && (
                <FieldRow
                  label={t('agentProviders.fields.thinking.label')}
                  hint={t('agentProviders.fields.thinking.description')}
                >
                  <SegmentedControl<AgentLocalThinking>
                    label={t('agentProviders.fields.thinking.label')}
                    value={settings.thinking ?? 'default'}
                    onChange={(value) => updateSetting('thinking', value)}
                    options={[
                      { value: 'default', label: t('agentProviders.fields.thinking.default') },
                      { value: 'off', label: t('agentProviders.fields.thinking.off') }
                    ]}
                  />
                </FieldRow>
              )}
              <FieldRow label={t('agentProviders.status.label')}>
                {busy === 'save' || busy === 'test' ? (
                  <span className="text-xs/4 text-muted-foreground">
                    {t('agentProviders.status.checking')}
                  </span>
                ) : connectionError ? (
                  <span
                    className="max-w-60 truncate text-xs/4 text-destructive"
                    title={connectionError}
                  >
                    {connectionError}
                  </span>
                ) : status ? (
                  <span className={cn('text-xs/4', STATUS_TEXT_CLASS.ready)}>
                    {t('agentProviders.status.connected')}
                  </span>
                ) : null}
                <button
                  type="button"
                  className={QUIET_ACTION}
                  onClick={() => void testConnection()}
                  disabled={busy !== null}
                >
                  {t('agentProviders.actions.test')}
                </button>
              </FieldRow>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </SettingsGroup>

      {inlineSlot}

      <SettingsGroup
        label={t('agentProviders.v2.permissions.group')}
        description={t('agentProviders.v2.permissions.hint')}
      >
        <SettingRow
          label={t('agentProviders.v2.permissions.access')}
          description={`${t('agentProviders.permissions.access.description')} ${t('agentProviders.permissions.access.builtInNote')}`}
        >
          <SegmentedControl<AgentAccessMode>
            label={t('agentProviders.v2.permissions.access')}
            value={preferences.accessMode}
            onChange={(value) => void changeAccessMode(value)}
            options={[
              { value: 'vault_only', label: t('agentProviders.permissions.access.vaultOnly') },
              {
                value: 'computer_access',
                label: t('agentProviders.permissions.access.computerAccess')
              }
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t('agentProviders.v2.permissions.changes')}
          description={t('agentProviders.permissions.confirm.description')}
        >
          <SegmentedControl<AgentToolApprovalMode>
            label={t('agentProviders.v2.permissions.changes')}
            value={preferences.toolApprovalMode}
            onChange={(value) => void changeToolApprovalMode(value)}
            options={[
              { value: 'ask', label: t('agentProviders.permissions.confirm.askBeforeChanges') },
              {
                value: 'always_accept',
                label: t('agentProviders.permissions.confirm.alwaysAllow')
              }
            ]}
          />
        </SettingRow>
        {preferencesSaveFailed && (
          <p role="alert" className="py-2.5 text-xs/4 text-destructive">
            {t('agentProviders.v2.permissions.saveFailed')}
          </p>
        )}
      </SettingsGroup>

      <SettingsGroup
        label={t('agentProviders.v2.alwaysAllowed.group')}
        description={t('agentProviders.alwaysAllowed.description')}
      >
        {alwaysAllowed.length === 0 ? (
          <div className="flex min-h-11 items-center py-2.5 text-xs/4 text-muted-foreground">
            {t('agentProviders.alwaysAllowed.empty')}
          </div>
        ) : (
          alwaysAllowed.map((toolName) => (
            <div key={toolName} className="flex min-h-11 items-center justify-between gap-4 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <code className="min-w-0 truncate font-mono text-xs/4 text-foreground">
                  {toolName}
                </code>
                {/* Granted before note and journal edits moved to in-page
                    review. Kept so it can still be revoked, but the gate no
                    longer honours it, and the row has to say so. */}
                {isInPageReviewTool(toolName) ? (
                  <span className="text-xs/4 text-muted-foreground">
                    {t('agentProviders.alwaysAllowed.ignoredInPageReview')}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className={QUIET_ACTION}
                aria-label={t('agentProviders.alwaysAllowed.revokeLabel', { tool: toolName })}
                onClick={() => void revokeAlwaysAllowed(toolName)}
              >
                {t('agentProviders.alwaysAllowed.revoke')}
              </button>
            </div>
          ))
        )}
      </SettingsGroup>

      <AgentMemoryGroup />
    </div>
  )
}
