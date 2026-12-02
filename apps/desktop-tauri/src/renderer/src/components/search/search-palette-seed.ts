/**
 * A character typed after ⌘K while ⌘K waited for a pane chord. That key opens the
 * search palette, which starts with the character in its input, as if typed there.
 */
let seed: string | null = null

export function seedSearchPalette(text: string): void {
  seed = text
}

/** The seeded character, once: the palette that opens takes it. */
export function takeSearchPaletteSeed(): string | null {
  const text = seed
  seed = null
  return text
}
