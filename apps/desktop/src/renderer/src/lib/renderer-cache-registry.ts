/**
 * Zero-import registry for module-level renderer caches that tests reset in `afterEach`.
 *
 * Kept free of imports (like `vault-status-cache.ts`) so `tests/setup-dom.ts` can reset
 * caches without pre-loading hooks or services before per-file `vi.mock(...)` factories run.
 */
const resetters = new Set<() => void>()

export function registerRendererCacheReset(reset: () => void): void {
  resetters.add(reset)
}

/** Test-only reset of every registered renderer cache. */
export function resetRendererCaches(): void {
  for (const reset of resetters) reset()
}
