/**
 * Whether an error from a CLI or provider indicates that the chosen model was
 * rejected (unsupported on the active account/login, unknown, or unavailable).
 * Mirrors `is_model_rejected_error` in `crates/memry-desktop/src/agent/backends/models.rs`.
 */
export function isModelRejectedError(message: string): boolean {
  const lower = message.toLowerCase()
  if (
    lower.includes('model_not_found') ||
    lower.includes('model not found') ||
    lower.includes('unknown model') ||
    lower.includes('invalid model') ||
    lower.includes('unsupported model') ||
    lower.includes('not supported when using codex')
  ) {
    return true
  }
  if (!lower.includes('model')) return false
  return [
    'not supported',
    'not available',
    'does not exist',
    'may not exist',
    'not found',
    'not allowed',
    'not permitted',
    'no access to',
    'not have access to',
    'issue with the selected model',
    'requires a pro',
    'requires a max',
    'unavailable for your'
  ].some((needle) => lower.includes(needle))
}
