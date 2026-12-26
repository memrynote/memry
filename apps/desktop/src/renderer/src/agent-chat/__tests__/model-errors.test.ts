import { describe, expect, it } from 'vitest'

import { isModelRejectedError } from '../model-errors'

describe('isModelRejectedError', () => {
  it('matches model rejections from Codex, Claude, and Antigravity CLIs', () => {
    expect(
      isModelRejectedError(
        "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account."
      )
    ).toBe(true)
    expect(
      isModelRejectedError(
        'API Error: 404 model_not_found: The model `claude-opus-9` does not exist'
      )
    ).toBe(true)
    expect(
      isModelRejectedError('Invalid model: gemini-99-ultra is not available for your account')
    ).toBe(true)
    expect(
      isModelRejectedError(
        "There's an issue with the selected model (claude-opus-9). It may not exist or you may not have access to it."
      )
    ).toBe(true)
    expect(isModelRejectedError('This model requires a Pro plan.')).toBe(true)
  })

  it('ignores unrelated turn failures', () => {
    expect(isModelRejectedError('Connection refused')).toBe(false)
    expect(isModelRejectedError('Authentication failed: 401 Unauthorized')).toBe(false)
    expect(isModelRejectedError('Rate limit exceeded, please retry later')).toBe(false)
    expect(isModelRejectedError('Antigravity CLI produced no answer.')).toBe(false)
  })
})
