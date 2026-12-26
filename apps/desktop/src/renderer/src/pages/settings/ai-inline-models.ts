import type {
  AgentLocalProviderSettings,
  InlineAiSettings as AIInlineSettings
} from '../../../../generated/bindings'

export const INLINE_MODEL_PRESETS: Record<AIInlineSettings['provider'], string[]> = {
  ollama: ['qwen3.5', 'gemma4', 'gpt-oss', 'qwen3', 'llama3.2'],
  openai: [
    'gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-6.1-sol',
    'gpt-6-luna'
  ],
  anthropic: [
    'claude-sonnet-5-6',
    'claude-opus-5-6',
    'claude-fable-5-2',
    'claude-haiku-5-5',
    'claude-sonnet-5-5',
    'claude-opus-5-5'
  ],
  google: ['gemini-3.8-flash', 'gemini-4-argon', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'],
  custom: []
}

export const INLINE_BASE_URL_DEFAULTS: Record<AIInlineSettings['provider'], string> = {
  ollama: 'http://localhost:11434/v1',
  openai: '',
  anthropic: '',
  google: '',
  custom: ''
}

const NON_CHAT_OPENAI =
  /^(text-embedding|whisper|tts-|dall-e|omni-moderation|text-moderation|babbage-|davinci-|curie|ada\b|gpt-image|sora|gpt-audio|gpt-realtime|computer-use)/i
const NON_CHAT_OPENAI_SUFFIX = /-(embedding|transcribe|tts|audio|realtime|image)(?:-|$)/i
const NON_CHAT_GOOGLE = /^(embedding|text-embedding|imagen|veo|aqa|bison|gecko|learnlm)/i
const NON_CHAT_GOOGLE_SUFFIX = /-(tts|image|audio|embedding)(?:-|$)/i

/**
 * `raw` as Rust's `parse_base` takes a custom endpoint: an http(s) URL with a host and no user
 * name or password, else null. `new URL`, since WebKit before Safari 18 has no `URL.parse`.
 */
export function parseInlineEndpoint(raw: string): URL | null {
  try {
    const url = new URL(raw.trim())
    const web = url.protocol === 'https:' || url.protocol === 'http:'
    return web && url.host && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

/**
 * Removes obvious non-chat entries (embeddings, audio, image, moderation) from a
 * provider's live `/models` response while keeping deduplicated order. Falls back
 * to the deduplicated raw list if every entry would be filtered out.
 */
export function filterInlineChatModels(
  provider: AIInlineSettings['provider'],
  models: string[]
): string[] {
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const raw of models) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    deduped.push(id)
  }
  if (provider === 'ollama' || provider === 'custom') return deduped

  const filtered = deduped.filter((id) => {
    if (provider === 'openai') {
      return !NON_CHAT_OPENAI.test(id) && !NON_CHAT_OPENAI_SUFFIX.test(id)
    }
    if (provider === 'google') {
      return !NON_CHAT_GOOGLE.test(id) && !NON_CHAT_GOOGLE_SUFFIX.test(id)
    }
    return true
  })
  return filtered.length > 0 ? filtered : deduped
}

/**
 * Model list shown in the picker: live models when available, else built-in
 * frontier presets, always keeping the currently selected model at the top.
 */
export function mergeInlineModelChoices(
  provider: AIInlineSettings['provider'],
  selectedModel: string,
  endpointModels: string[] | null
): string[] {
  const filtered = endpointModels ? filterInlineChatModels(provider, endpointModels) : []
  const base = filtered.length > 0 ? filtered : (INLINE_MODEL_PRESETS[provider] ?? [])
  return selectedModel && !base.includes(selectedModel) ? [selectedModel, ...base] : base
}

/**
 * Translates an Agent Local Model configuration into an Inline Editing update
 * so users who already configured Ollama, LM Studio, llama.cpp, or a custom
 * OpenAI-compatible server can reuse it with one click.
 */
export function localProviderToInlinePatch(
  local: AgentLocalProviderSettings | null | undefined
): Pick<AIInlineSettings, 'provider' | 'baseUrl' | 'model'> | null {
  if (!local) return null
  const baseUrl = local.baseUrl.trim()
  if (!baseUrl || !parseInlineEndpoint(baseUrl)) return null
  const model = local.model.trim()
  if (!model) return null
  return {
    provider: local.preset === 'ollama' ? 'ollama' : 'custom',
    baseUrl,
    model
  }
}
