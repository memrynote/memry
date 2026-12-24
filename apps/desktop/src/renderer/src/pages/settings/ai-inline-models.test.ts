import { describe, expect, it } from 'vitest'

import {
  filterInlineChatModels,
  localProviderToInlinePatch,
  mergeInlineModelChoices
} from './ai-inline-models'

describe('ai-inline-models', () => {
  it('filters non-chat models for OpenAI and Google while preserving chat models', () => {
    expect(
      filterInlineChatModels('openai', [
        'gpt-6.3-astra',
        'text-embedding-3-large',
        'whisper-1',
        'tts-1-hd',
        'dall-e-3',
        'omni-moderation-latest',
        'gpt-6.2-sol',
        'gpt-6.2-sol',
        'gpt-audio-mini'
      ])
    ).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol'])

    expect(
      filterInlineChatModels('google', [
        'gemini-3.8-flash',
        'text-embedding-004',
        'imagen-3.0-generate-002',
        'veo-2.0-generate-001',
        'gemini-4-argon',
        'gemini-2.5-flash-tts'
      ])
    ).toEqual(['gemini-3.8-flash', 'gemini-4-argon'])
  })

  it('keeps the selected model at the top when live models do not contain it', () => {
    expect(mergeInlineModelChoices('anthropic', 'claude-custom', ['claude-opus-5-6'])).toEqual([
      'claude-custom',
      'claude-opus-5-6'
    ])
  })

  it('maps configured local agent servers into an inline provider patch', () => {
    expect(
      localProviderToInlinePatch({
        preset: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen3.5',
        apiKeyConfigured: false,
        allowNonLoopback: false,
        thinking: 'default'
      })
    ).toEqual({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3.5'
    })

    expect(
      localProviderToInlinePatch({
        preset: 'lm_studio',
        baseUrl: 'http://localhost:1234/v1',
        model: 'llama-3.3',
        apiKeyConfigured: false,
        allowNonLoopback: false,
        thinking: 'default'
      })
    ).toEqual({
      provider: 'custom',
      baseUrl: 'http://localhost:1234/v1',
      model: 'llama-3.3'
    })

    expect(
      localProviderToInlinePatch({
        preset: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: '',
        apiKeyConfigured: false,
        allowNonLoopback: false,
        thinking: 'default'
      })
    ).toBeNull()
  })
})
