import type { NoteLargeFileInfo, NoteSizeClass } from '../../contracts/src/notes-api.ts'

export interface NoteFrontmatter {
  tags?: string[]
  aliases?: string[]
  [key: string]: unknown
}

export interface Note {
  id: string
  path: string
  title: string
  content: string
  frontmatter: NoteFrontmatter
  created: Date
  modified: Date
  /** Header and inline `#tags` together: the set the editor turns into chips. */
  tags: string[]
  /** The frontmatter `tags:` list alone: what the tags row shows and `headerTags` edits change. */
  headerTags: string[]
  aliases: string[]
  wordCount: number
  properties: Record<string, unknown>
  emoji?: string | null
  iconColor?: string | null
  /** The note's changes never leave this device. Absent where a read does not report it. */
  localOnly?: boolean
  /**
   * Absent on notes from older app versions, which is read as `'note'`.
   * `'large-file'` opens read-only instead of in the editor.
   */
  sizeClass?: NoteSizeClass
  /** The measurements behind `'large-file'`; absent for note class. */
  largeFile?: NoteLargeFileInfo | null
  /** True when `content` is empty because the body was deliberately not sent. */
  contentOmitted?: boolean
}

export interface NoteListItem {
  id: string
  path: string
  title: string
  created: Date
  modified: Date
  tags: string[]
  /** Other names (frontmatter `aliases`); omitted by `fields: 'tree'` lists. */
  aliases?: string[]
  /**
   * Null until the file's body has been read. Vault ingest lists a new file
   * from `stat` alone, so a freshly added row is not measured yet.
   */
  wordCount: number | null
  snippet?: string | null
  emoji?: string | null
  iconColor?: string | null
  /** Ids of the note's task lines in document order; absent until the body is read. */
  taskIds?: string[]
  localOnly?: boolean
  fileType?: 'markdown' | 'pdf' | 'image' | 'audio' | 'video'
  mimeType?: string | null
  fileSize?: number | null
  /** Set on journal entries, which only `includeJournals` lists return. */
  journalDate?: string | null
}

export interface FileMetadata {
  id: string
  path: string
  absolutePath: string
  title: string
  fileType: 'pdf' | 'image' | 'audio' | 'video'
  mimeType: string | null
  fileSize: number | null
  created: Date
  modified: Date
  transcription?: string | null
  transcriptionStatus?: 'pending' | 'processing' | 'complete' | 'failed' | null
}

export interface WikiLinkResolution {
  id: string
  path: string
  title: string
  fileType: 'markdown' | 'pdf' | 'image' | 'audio' | 'video'
  /** Authoritative journal day; journal entries may have imported, non-date ids. */
  journalDate?: string | null
}

/**
 * A resolution that read the target as wiki-link grammar, not as a bare title.
 *
 * `resolveByTitle` is heading-blind by contract, so `[[Meeting#Decisions]]`
 * misses it entirely; this reads the note half first and falls back to the raw
 * string, which is what keeps a note really named `Sprint #4` reachable.
 */
export interface WikiLinkTargetResolution extends WikiLinkResolution {
  /** The heading to scroll to, or `null` when the link names none. */
  heading: string | null
}

/**
 * `resolveTitles` result: each requested title mapped to the note it resolves
 * to (exact first, case-insensitive fallback — same rule as `resolveByTitle`),
 * or `null` for a miss. Broken-link detection reads only the null-ness.
 */
export type WikiLinkTitleResolutions = Record<string, { id: string; path: string } | null>

export interface WikiLinkPreview {
  id: string
  title: string
  emoji: string | null
  iconColor?: string | null
  snippet: string | null
  tags: Array<{ name: string; color: string }>
  createdAt: string
  /** The other name the link was written with, or `null` when it named the title or path. */
  matchedName: string | null
  /** Vault-relative path, so a relative `cover` image can be resolved. */
  path: string
  /** Raw frontmatter `cover` (an image ref or `wash:<id>`); parse with `parseCoverValue`. */
  cover: string | null
  /** The note's `description` property, or `null` when it has none or is not text. */
  description: string | null
  /**
   * The plain text of the note's opening as the editor shows it, for a link card
   * with no description to show. Read only when the note has no description, so
   * it is `null` there as well as for a note with no text.
   */
  bodyText: string | null
}
