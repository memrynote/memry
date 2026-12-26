import { toast } from 'sonner'
import { persistAgentModelPreference } from '@/agent-chat/agent-model-preference'
import { recordOnboarded } from '@/components/onboarding/onboarding-record'
import { STAR_PROMPT_KEY } from '@/components/onboarding/star-prompt'
import { telemetryService } from '@/services/app-services'
import { createLogger } from '@/lib/logger'
import { trackTelemetry } from '@/lib/telemetry'
import { importService } from '@/services/import-service'
import { settingsService } from '@/services/settings-service'
import { vaultService } from '@/services/vault-service'
import { finishFirstRunWizard } from './first-run-store'
import {
  activeImports,
  themeSettingsFor,
  type ImportChoice,
  type WizardDraft
} from './wizard-model'

const log = createLogger('Onboarding:Apply')

type Translate = (key: string, options?: Record<string, unknown>) => string

type ApplyResult =
  | { kind: 'complete' | 'open-failed' }
  | { kind: 'opened'; path: string; existingVault: boolean }

function startImport(choice: ImportChoice, expectedVaultPath: string, t: Translate): void {
  importService
    .start({
      expectedVaultPath,
      importId: crypto.randomUUID(),
      importerId: choice.importerId,
      sourcePaths: choice.sourcePaths
    })
    .then((result) => {
      if ('error' in result) throw new Error(result.error)
      toast.success(t('onboardingWizard.ready.importDone', { source: choice.label }))
    })
    .catch((error: unknown) => {
      log.warn('Onboarding import failed', { importer: choice.importerId, error })
      toast.error(t('onboardingWizard.ready.importFailed', { source: choice.label }))
    })
}

function complete(path: 'new' | 'returning'): void {
  try {
    if (localStorage.getItem(STAR_PROMPT_KEY) === null)
      localStorage.setItem(STAR_PROMPT_KEY, 'pending')
  } catch (error) {
    log.warn('Arming the star prompt failed', error)
  }
  void trackTelemetry('onboarding_completed', {
    surface: 'onboarding',
    action: path,
    result: 'success'
  })
  finishFirstRunWizard()
}

/**
 * Opens the vault the user set up and writes their choices into it before the
 * app mounts. A folder that is already a Memry vault keeps its own settings and
 * gets no imports.
 */
export async function applyNewUser(draft: WizardDraft, t: Translate): Promise<ApplyResult> {
  const folder = draft.folder
  if (!folder) return { kind: 'open-failed' }

  const metrics = await telemetryService.setEnabled(draft.telemetry)
  if (!metrics.success) return { kind: 'open-failed' }
  const existingVault = folder.kind !== 'new' && folder.existingVault
  let path: string
  if (folder.kind === 'opened') {
    path = folder.path
    const current = await vaultService.getStatus()
    if (!current.isOpen || current.path !== path) return { kind: 'opened', path, existingVault }
  } else {
    const opened =
      folder.kind === 'new'
        ? await vaultService.create(folder.parent, folder.name)
        : await vaultService.select(folder.path)
    if (!opened.success || !opened.vault) return { kind: 'open-failed' }
    path = opened.vault.path
  }

  try {
    if (!existingVault) {
      const writes = await Promise.allSettled([
        settingsService.setGeneralSettings({
          ...themeSettingsFor(draft.theme, draft.editorTheme),
          expectedVaultPath: path
        }),
        settingsService.setFeaturesSettings({ ...draft.features, expectedVaultPath: path }),
        settingsService.setAISettings({ enabled: draft.aiEnabled, expectedVaultPath: path })
      ])
      if (writes.some((write) => write.status === 'rejected' || !write.value.success)) {
        return { kind: 'opened', path, existingVault }
      }
    }
    await recordOnboarded(path)
  } catch {
    log.warn('Recording onboarding failed')
    return { kind: 'opened', path, existingVault }
  }
  if (!existingVault) {
    for (const choice of activeImports(draft)) startImport(choice, path, t)
  }
  if (draft.aiEnabled && draft.agent) {
    persistAgentModelPreference({ provider: draft.agent, models: {} })
  }
  // Sent only once the user has turned metrics on, never before the choice.
  if (draft.telemetry) {
    void trackTelemetry('onboarding_started', { surface: 'onboarding', action: 'wizard' })
  }
  complete('new')
  return { kind: 'complete' }
}

/** The returning user's vault is already open; it brings its own synced settings. */
export async function applyReturningUser(path: string): Promise<void> {
  await recordOnboarded(path)
  void trackTelemetry('onboarding_started', { surface: 'onboarding', action: 'returning' })
  complete('returning')
}
