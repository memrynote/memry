import type { FileType } from '@memry/shared/file-types'
import type { NoteEventSource } from '@memry/contracts/notes-api'

export interface MarkdownNoteProjection {
  kind: 'markdown'
  noteId: string
  path: string
  title: string
  fileType: 'markdown'
  localOnly: boolean
  contentHash: string | null
  wordCount: number | null
  characterCount: number | null
  snippet: string | null
  date: string | null
  emoji: string | null
  iconColor?: string | null
  /**
   * Raw `cover` frontmatter value, null when the note has none. Undefined when
   * the frontmatter was not read (tier 0, large-file tier): the indexed cover stays.
   */
  cover?: string | null
  /** Hash of the parsed frontmatter. Undefined when it was not read: the indexed hash stays. */
  frontmatterHash?: string
  createdAt: string
  modifiedAt: string
  /**
   * Null when the body has not been read. Tier 0 of vault ingest builds a row
   * from `stat`, path and title alone, so a 250 MB paste costs one `stat`
   * rather than a multi-hundred-megabyte allocation; the idle backfill then
   * republishes the same note with its body. Consumers that derive state from
   * the body must skip a null rather than treat it as an empty note.
   */
  parsedContent: string | null
  /** Only set by tier 0, where it is the one thing `stat` knows about the body. */
  fileSize?: number | null
  /** Header and inline tags together, header spelling first. */
  tags: string[]
  /** The subset of `tags` in the frontmatter `tags:` list. */
  headerTags: string[]
  /**
   * Null when the frontmatter was not read: tier 0 and the large-file tier.
   * An empty object means the note has no properties, which unlinks it from
   * every project; null must never be read that way.
   */
  properties: Record<string, unknown> | null
  aliases: string[] | null
  wikiLinks: string[]
}

export interface FileNoteProjection {
  kind: 'file'
  noteId: string
  path: string
  title: string
  fileType: Exclude<FileType, 'markdown'>
  mimeType: string | null
  fileSize: number
  createdAt: string
  modifiedAt: string
}

export type NoteProjectionRecord = MarkdownNoteProjection | FileNoteProjection

export type ProjectionEvent =
  | {
      type: 'note.upserted'
      note: NoteProjectionRecord
      /** What caused the upsert; the notes its link changes touch are announced with it. Default `'internal'`. */
      source?: NoteEventSource
    }
  | {
      type: 'note.deleted'
      noteId: string
      path?: string
    }
  | {
      /** The note's `extracted_text` rows changed; search and embeddings re-read them. */
      type: 'note.text-extracted'
      noteId: string
    }
  | {
      /**
       * The note's frontmatter `tags:` as read by vault/header-tag-backfill.ts,
       * for its tag rows an older build wrote without a header flag.
       */
      type: 'note.header-tags-resolved'
      noteId: string
      headerTags: string[]
    }
  | {
      type: 'task.upserted'
      taskId: string
    }
  | {
      type: 'task.deleted'
      taskId: string
    }
  | {
      type: 'inbox.upserted'
      itemId: string
    }
  | {
      type: 'inbox.deleted'
      itemId: string
    }
  | {
      type: 'inbox.filed'
      itemId: string
    }
  | {
      type: 'inbox.unfiled'
      itemId: string
    }
  | {
      type: 'inbox.archived'
      itemId: string
    }
  | {
      type: 'inbox.unarchived'
      itemId: string
    }

export interface ProjectionProjector {
  name: string
  /**
   * Lane nothing reads back synchronously, so `flush()` does not wait for it.
   *
   * `flushProjectionEvents()` exists to make *index-DB* derived state visible to
   * the next read, and the indexer awaits it once per file. Waiting for the
   * embedding lane there put a ~210MB model load plus per-note CPU inference in
   * front of every file the 8-worker pool touched (#1078). A background lane
   * still receives every event, in publish order, and still drains on its own;
   * only the barrier is lifted. `stop({ drain: true })` drains it like any other.
   */
  background?: boolean
  handles(event: ProjectionEvent): boolean
  project(event: ProjectionEvent): void | Promise<void>
  rebuild(): unknown
  /**
   * Consistency pass. Runs backgrounded on every vault open, so it must stop
   * promptly when `signal` aborts — otherwise a vault switch leaves the old
   * pass reading the previous vault against a closed database (#993).
   */
  reconcile(signal?: AbortSignal): unknown
}

export interface ProjectionLogger {
  debug?: (message: string, meta?: unknown) => void
  info?: (message: string, meta?: unknown) => void
  warn?: (message: string, meta?: unknown) => void
  error?: (message: string, meta?: unknown) => void
}
