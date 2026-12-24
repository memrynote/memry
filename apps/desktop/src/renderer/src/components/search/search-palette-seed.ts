/**
 * A character typed after ⌘K while ⌘K waited for a pane chord. That key opens the
 * search palette, which starts with the character in its input, as if typed there.
 * A seed the palette does not take within `SEARCH_SEED_TTL_MS` (it never opened, or
 * the key closed it) is dropped, so a later open never shows a stale character.
 */
export const SEARCH_SEED_TTL_MS = 1000

let seed: { text: string; expiry: ReturnType<typeof setTimeout> } | null = null

export function seedSearchPalette(text: string): void {
  takeSearchPaletteSeed()
  seed = { text, expiry: setTimeout(() => (seed = null), SEARCH_SEED_TTL_MS) }
}

/** The seeded character, once: the palette that opens takes it. */
export function takeSearchPaletteSeed(): string | null {
  if (seed === null) return null
  clearTimeout(seed.expiry)
  const { text } = seed
  seed = null
  return text
}
