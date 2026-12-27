import type {
  AgentBackendModelList,
  AgentBackendModelOption,
  AgentCliBackendId,
  AttachmentInput,
  BackendStatusesResponse
} from '@memry/contracts/ipc-agent'

import type { AgentLocalProviderSettings } from '../../../generated/bindings'
import type { AgentProvider } from './agent-model-preference'

const DEFAULT_CLAUDE_MODEL = 'opus'

export const DEFAULT_SELECTED_MODELS: Record<AgentCliBackendId, string | null> = {
  claude_cli: DEFAULT_CLAUDE_MODEL,
  codex_cli: null,
  antigravity_cli: null
}

export const EMPTY_MODEL_OPTIONS: Record<AgentCliBackendId, AgentBackendModelList | null> = {
  claude_cli: null,
  codex_cli: null,
  antigravity_cli: null
}

export const MODEL_LABEL_FALLBACKS: Record<AgentCliBackendId, Record<string, string>> = {
  claude_cli: {
    fable: 'Fable',
    opus: 'Opus',
    sonnet: 'Sonnet',
    haiku: 'Haiku'
  },
  codex_cli: {
    'gpt-6.3-astra': 'GPT-6.3-Astra',
    'gpt-6.2-astra': 'GPT-6.2-Astra',
    'gpt-6.2-sol': 'GPT-6.2-Sol',
    'gpt-6.1-terra': 'GPT-6.1 Terra',
    'gpt-6.1-sol': 'GPT-6.1-Sol',
    'gpt-6-astra': 'GPT-6-Astra',
    'gpt-6-sol': 'GPT-6-Sol',
    'gpt-6-luna': 'GPT-6-Luna',
    'gpt-5.6-luna': 'GPT-5.6-Luna'
  },
  antigravity_cli: {
    'gemini-4-neon-high': 'Gemini Neon (High)',
    'gemini-4-neon-xhigh': 'Gemini Neon (XHigh)',
    'gemini-4-neon-medium': 'Gemini Neon (Medium)',
    'gemini-4-neon-low': 'Gemini Neon (Low)',
    'gemini-4-carbon-high': 'Gemini Carbon (High)',
    'gemini-4-carbon-medium': 'Gemini Carbon (Medium)',
    'gemini-4-carbon-low': 'Gemini Carbon (Low)',
    'gemini-helium-high': 'Gemini Helium (High)',
    'gemini-helium-xhigh': 'Gemini Helium (XHigh)',
    'gemini-helium-medium': 'Gemini Helium (Medium)',
    'gemini-helium-low': 'Gemini Helium (Low)',
    'gemini-4-hydrogen-high': 'Gemini Hydrogen (High)',
    'gemini-4-hydrogen-xhigh': 'Gemini Hydrogen (XHigh)',
    'gemini-4-hydrogen-medium': 'Gemini Hydrogen (Medium)',
    'gemini-4-hydrogen-low': 'Gemini Hydrogen (Low)',
    'gemini-pro-orchestrator-neon': 'Orchestrator (Neon)',
    'gemini-pro-orchestrator': 'Orchestrator (Carbon)',
    'claude-opus-5-5-high': 'Claude Opus 5.5 (High)',
    'claude-opus-5-5-medium': 'Claude Opus 5.5 (Medium)',
    'claude-opus-5-5-low': 'Claude Opus 5.5 (Low)',
    'claude-sonnet-5-5-high': 'Claude Sonnet 5.5 (High)',
    'claude-sonnet-5-5-medium': 'Claude Sonnet 5.5 (Medium)',
    'claude-sonnet-5-5-low': 'Claude Sonnet 5.5 (Low)'
  }
}

export const CLI_PROVIDER_LABEL_KEYS: Record<AgentCliBackendId, string> = {
  claude_cli: 'agentChat.composer.providers.claude',
  codex_cli: 'agentChat.composer.providers.codex',
  antigravity_cli: 'agentChat.composer.providers.antigravity'
}

export function isCliProvider(provider: AgentProvider): provider is AgentCliBackendId {
  return provider !== 'local_openai_compatible'
}

/** Loaded catalogue for a backend, falling back to the built-in labels. */
export function catalogFor(
  modelOptions: Record<AgentCliBackendId, AgentBackendModelList | null>,
  backend: AgentCliBackendId
): AgentBackendModelOption[] {
  const loaded = modelOptions[backend]?.models
  if (loaded?.length) return loaded
  return Object.entries(MODEL_LABEL_FALLBACKS[backend]).map(([id, label]) => ({ id, label }))
}

/**
 * Whether the backend takes an effort of its own. Antigravity does not: its model ids name the
 * effort, so the slider picks between ids instead (`composer-model-rows.ts`). The Ollama preset
 * ignores the built-in backend's depth.
 */
export function hasEffortControl(
  provider: AgentProvider,
  localSettings: AgentLocalProviderSettings | null
): boolean {
  if (provider === 'local_openai_compatible') {
    return localSettings !== null && localSettings.preset !== 'ollama'
  }
  return provider === 'claude_cli' || provider === 'codex_cli'
}

/**
 * Which CLI backends the picker may offer, and whether the runtime itself is
 * down. Every backend is read through `?.` rather than assumed present. An
 * absent status is read as "not yet known" (permissive) so rows do not flicker
 * during bootstrap.
 */
export function cliAvailability(statuses: BackendStatusesResponse | null | undefined): {
  claude: boolean
  codex: boolean
  antigravity: boolean
  runtimeUnavailable: boolean
} {
  const backends: AgentCliBackendId[] = ['claude_cli', 'codex_cli', 'antigravity_cli']
  return {
    claude: statuses?.claude_cli?.available !== false,
    codex: statuses?.codex_cli?.available !== false,
    antigravity: statuses?.antigravity_cli?.available !== false,
    runtimeUnavailable: backends.some(
      (backend) => statuses?.[backend]?.reason === 'agent_unavailable'
    )
  }
}

export function dedupeAttachments(attachments: AttachmentInput[]): AttachmentInput[] {
  const seen = new Set<string>()
  return attachments.filter((attachment) => {
    const key = `${attachment.kind}:${attachment.ref_id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
