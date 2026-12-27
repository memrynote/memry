import { nameKey, type NameKey } from '@memry/shared/note-names'
import { noteLinkStem } from '@memry/shared/wiki-target'
import { fuzzyScore } from './fuzzy-search'

export interface NamedNote {
  id: string
  title: string
  path: string
  aliases?: readonly string[]
}

export interface NoteNameMatch<T extends NamedNote> {
  note: T
  name: string | null
}

interface IndexedAlias {
  readonly name: string
  readonly lower: string
}

interface IndexedNote<T extends NamedNote> {
  readonly note: T
  readonly titleLower: string
  readonly aliases: readonly IndexedAlias[]
}

export interface NoteNameIndex<T extends NamedNote> {
  readonly notes: readonly T[]
  readonly indexed: readonly IndexedNote<T>[]
  readonly sharedTitles: ReadonlySet<string>
  readonly sharedNames: ReadonlySet<string>
  readonly exactTitlesByKey: ReadonlyMap<NameKey, readonly T[]>
  readonly exactNamesByKey: ReadonlyMap<NameKey, readonly NoteNameMatch<T>[]>
  readonly targets: ReadonlyMap<T, string>
  readonly byTargetLower: ReadonlyMap<string, T>
  readonly byTitleLower: ReadonlyMap<string, T>
}

function formatPathTarget(path: string): string {
  const stem = noteLinkStem(path)
  return stem.includes('/') ? stem : `/${stem}`
}

/**
 * Pre-computes folded titles, alias keys, duplicate title/name sets, link
 * targets, and exact-match lookup maps once per note-list refresh so
 * per-keystroke wiki-link ranking only runs charCode fuzzy scoring.
 */
export function createNoteNameIndex<T extends NamedNote>(notes: readonly T[]): NoteNameIndex<T> {
  const titleCounts = new Map<string, number>()
  const aliasCounts = new Map<string, number>()
  const exactTitlesByKey = new Map<NameKey, T[]>()
  const exactNamesByKey = new Map<NameKey, NoteNameMatch<T>[]>()
  const byTitleLower = new Map<string, T>()
  const indexed: IndexedNote<T>[] = []

  for (let i = 0; i < notes.length; i++) {
    const note = notes[i]
    const titleLower = note.title.toLowerCase()
    titleCounts.set(titleLower, (titleCounts.get(titleLower) ?? 0) + 1)
    if (!byTitleLower.has(titleLower)) {
      byTitleLower.set(titleLower, note)
    }

    const titleKey = nameKey(note.title)
    if (titleKey !== null) {
      const bucket = exactTitlesByKey.get(titleKey)
      if (bucket) {
        bucket.push(note)
      } else {
        exactTitlesByKey.set(titleKey, [note])
      }
    }

    const rawAliases = note.aliases
    let indexedAliases: IndexedAlias[] = []
    if (rawAliases && rawAliases.length > 0) {
      indexedAliases = []
      const seenAliasKeys = rawAliases.length > 1 ? new Set<NameKey>() : null
      for (let j = 0; j < rawAliases.length; j++) {
        const alias = rawAliases[j]
        const aliasKey = nameKey(alias)
        indexedAliases.push({ name: alias, lower: alias.toLowerCase() })
        if (aliasKey !== null) {
          const bucket = exactNamesByKey.get(aliasKey)
          if (bucket) {
            bucket.push({ note, name: alias })
          } else {
            exactNamesByKey.set(aliasKey, [{ note, name: alias }])
          }

          if (!seenAliasKeys) {
            aliasCounts.set(aliasKey, (aliasCounts.get(aliasKey) ?? 0) + 1)
          } else if (!seenAliasKeys.has(aliasKey)) {
            seenAliasKeys.add(aliasKey)
            aliasCounts.set(aliasKey, (aliasCounts.get(aliasKey) ?? 0) + 1)
          }
        }
      }
    }

    indexed.push({ note, titleLower, aliases: indexedAliases })
  }

  const sharedTitlesSet = new Set<string>()
  for (const [title, count] of titleCounts) {
    if (count > 1) sharedTitlesSet.add(title)
  }

  const sharedNamesSet = new Set<string>()
  for (const [aliasKey, count] of aliasCounts) {
    if (count > 1) sharedNamesSet.add(aliasKey)
  }

  const targets = new Map<T, string>()
  const byTargetLower = new Map<string, T>()
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i]
    const target = sharedTitlesSet.has(entry.titleLower)
      ? formatPathTarget(entry.note.path)
      : entry.note.title
    targets.set(entry.note, target)
    const targetLower = target.toLowerCase()
    if (!byTargetLower.has(targetLower)) {
      byTargetLower.set(targetLower, entry.note)
    }
  }

  return {
    notes,
    indexed,
    sharedTitles: sharedTitlesSet,
    sharedNames: sharedNamesSet,
    exactTitlesByKey,
    exactNamesByKey,
    targets,
    byTargetLower,
    byTitleLower
  }
}

export function rankNoteNamesFromIndex<T extends NamedNote>(
  query: string,
  index: NoteNameIndex<T>
): NoteNameMatch<T>[] {
  const trimmed = query.trim()
  if (trimmed === '') return index.notes.map((note) => ({ note, name: null }))

  const key = nameKey(query)
  const loweredQuery = trimmed.toLowerCase()
  const seen = new Set<string>()
  const matches: NoteNameMatch<T>[] = []

  if (key !== null) {
    const exactTitles = index.exactTitlesByKey.get(key)
    if (exactTitles) {
      for (let i = 0; i < exactTitles.length; i++) {
        const note = exactTitles[i]
        if (seen.has(note.id)) continue
        seen.add(note.id)
        matches.push({ note, name: null })
      }
    }

    const exactNames = index.exactNamesByKey.get(key)
    if (exactNames) {
      for (let i = 0; i < exactNames.length; i++) {
        const entry = exactNames[i]
        if (seen.has(entry.note.id)) continue
        seen.add(entry.note.id)
        matches.push(entry)
      }
    }
  }

  const fuzzyScored: Array<{ note: T; name: string | null; score: number }> = []
  const indexed = index.indexed
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i]
    if (seen.has(entry.note.id)) continue

    let bestScore = 0
    let bestName: string | null = null

    const titleScore = fuzzyScore(entry.titleLower, loweredQuery)
    if (titleScore > 0) {
      bestScore = titleScore
    }

    const aliases = entry.aliases
    for (let j = 0; j < aliases.length; j++) {
      const aliasScore = fuzzyScore(aliases[j].lower, loweredQuery)
      if (aliasScore > bestScore) {
        bestScore = aliasScore
        bestName = aliases[j].name
      }
    }

    if (bestScore > 0) {
      fuzzyScored.push({ note: entry.note, name: bestName, score: bestScore })
    }
  }

  const sortedFuzzy = fuzzyScored.toSorted((a, b) => b.score - a.score)
  for (let i = 0; i < sortedFuzzy.length; i++) {
    const { note, name } = sortedFuzzy[i]
    if (seen.has(note.id)) continue
    seen.add(note.id)
    matches.push({ note, name })
  }

  return matches
}

export function findExactNoteInIndex<T extends NamedNote>(
  query: string,
  index: NoteNameIndex<T>
): T | undefined {
  const key = nameKey(query)
  if (key === null) return undefined
  return index.exactTitlesByKey.get(key)?.[0] ?? index.exactNamesByKey.get(key)?.[0]?.note
}

export function linkTargetFromIndex<T extends NamedNote>(note: T, index: NoteNameIndex<T>): string {
  return index.targets.get(note) ?? linkTargetFor(note, index.sharedTitles)
}

export function rankNoteNames<T extends NamedNote>(
  query: string,
  notes: readonly T[]
): NoteNameMatch<T>[] {
  const trimmed = query.trim()
  if (trimmed === '') return notes.map((note) => ({ note, name: null }))

  const key = nameKey(query)
  const loweredQuery = trimmed.toLowerCase()
  const exactTitles: NoteNameMatch<T>[] = []
  const exactNames: NoteNameMatch<T>[] = []
  const fuzzyScored: Array<{ note: T; name: string | null; score: number }> = []

  for (let i = 0; i < notes.length; i++) {
    const note = notes[i]
    let matchedExact = false

    if (nameKey(note.title) === key) {
      exactTitles.push({ note, name: null })
      matchedExact = true
    }

    const aliases = note.aliases
    if (aliases) {
      for (let j = 0; j < aliases.length; j++) {
        const alias = aliases[j]
        if (nameKey(alias) === key) {
          exactNames.push({ note, name: alias })
          matchedExact = true
        }
      }
    }

    if (matchedExact) continue

    let bestScore = 0
    let bestName: string | null = null
    const titleScore = fuzzyScore(note.title.toLowerCase(), loweredQuery)
    if (titleScore > 0) {
      bestScore = titleScore
    }
    if (aliases) {
      for (let j = 0; j < aliases.length; j++) {
        const alias = aliases[j]
        const aliasScore = fuzzyScore(alias.toLowerCase(), loweredQuery)
        if (aliasScore > bestScore) {
          bestScore = aliasScore
          bestName = alias
        }
      }
    }
    if (bestScore > 0) {
      fuzzyScored.push({ note, name: bestName, score: bestScore })
    }
  }

  const seen = new Set<string>()
  const matches: NoteNameMatch<T>[] = []
  for (const entry of exactTitles) {
    if (seen.has(entry.note.id)) continue
    seen.add(entry.note.id)
    matches.push(entry)
  }
  for (const entry of exactNames) {
    if (seen.has(entry.note.id)) continue
    seen.add(entry.note.id)
    matches.push(entry)
  }
  for (const { note, name } of fuzzyScored.toSorted((a, b) => b.score - a.score)) {
    if (seen.has(note.id)) continue
    seen.add(note.id)
    matches.push({ note, name })
  }
  return matches
}

export function isExactMatch(query: string, match: NoteNameMatch<NamedNote>): boolean {
  const key = nameKey(query)
  return key !== null && nameKey(match.name ?? match.note.title) === key
}

export function sharedTitles(notes: readonly NamedNote[]): Set<string> {
  const counts = new Map<string, number>()
  for (let i = 0; i < notes.length; i++) {
    const title = notes[i].title.toLowerCase()
    counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  const shared = new Set<string>()
  for (const [title, count] of counts) {
    if (count > 1) shared.add(title)
  }
  return shared
}

export function sharedNames(notes: readonly NamedNote[]): Set<string> {
  const counts = new Map<string, number>()
  for (let i = 0; i < notes.length; i++) {
    const aliases = notes[i].aliases
    if (!aliases || aliases.length === 0) continue
    if (aliases.length === 1) {
      const aliasKey = nameKey(aliases[0])
      if (aliasKey !== null) counts.set(aliasKey, (counts.get(aliasKey) ?? 0) + 1)
      continue
    }
    const perNote = new Set<NameKey>()
    for (let j = 0; j < aliases.length; j++) {
      const aliasKey = nameKey(aliases[j])
      if (aliasKey !== null && !perNote.has(aliasKey)) {
        perNote.add(aliasKey)
        counts.set(aliasKey, (counts.get(aliasKey) ?? 0) + 1)
      }
    }
  }
  const shared = new Set<string>()
  for (const [key, count] of counts) {
    if (count > 1) shared.add(key)
  }
  return shared
}

/**
 * What a link to `note` writes: its title, or, when another note shares that
 * title, its vault-root path stem (`Work/Plan`, `/Plan` at the root), which
 * the resolver reads as a path (#2562).
 */
export function linkTargetFor(note: NamedNote, shared: ReadonlySet<string>): string {
  if (!shared.has(note.title.toLowerCase())) return note.title
  return formatPathTarget(note.path)
}

/** The folder a duplicate-titled row shows so the two rows can be told apart. */
export function folderOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '/' : path.slice(0, slash)
}
