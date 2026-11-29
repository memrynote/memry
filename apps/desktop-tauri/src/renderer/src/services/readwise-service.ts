import type {
  ImportPreview,
  ImportPreviewResponse,
  ReadwiseBookCommandInput,
  ReadwiseDeletedBook,
  ReadwiseRestoreBookInput,
  ReadwiseSetOptionsInput
} from '@memry/contracts/import-channels'
import { commands, events } from '../../../generated/bindings'
import { extractErrorMessage } from '../lib/ipc-error'
import { subscribeToEvent } from './tauri-event'

/**
 * The Readwise page over its Rust commands (`ipc/readwise-import-handlers.ts`), in Electron's
 * shapes: a value on success, `{ success: false, error }` with the command's sentence on
 * failure.
 */
type Failure = { success: false; error: string }

async function settle<T>(run: () => Promise<T>): Promise<T | Failure> {
  try {
    return await run()
  } catch (error) {
    return { success: false, error: extractErrorMessage(error, '') }
  }
}

const done = { success: true as const }

export const readwiseService = {
  status: () => settle(() => commands.importReadwiseStatus()),

  connect: (input: { token: string }) => settle(() => commands.importReadwiseConnect(input.token)),

  /**
   * `import:preview` for Readwise: the first import's counts per category, nothing written.
   * `importService.cancel` with the same `importId` stops it.
   */
  preview: (input: { importId: string }): Promise<ImportPreviewResponse> =>
    settle(async () => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `sampleTitles` differs (`| null`), and Rust omits a None field
      const preview = (await commands.importReadwisePreview(input.importId)) as ImportPreview
      return { success: true as const, preview }
    }),

  /** "Sync here instead": resolves once the claim reached the server and the token is stored. */
  takeOver: (input: { token: string }) =>
    settle(() => commands.importReadwiseTakeOver(input.token)),

  disconnect: () =>
    settle(async () => {
      await commands.importReadwiseDisconnect()
      return done
    }),

  syncNow: () =>
    settle(async () => {
      await commands.importReadwiseSyncNow()
      return done
    }),

  setOptions: (input: ReadwiseSetOptionsInput) => {
    const categories = input.categories
    return settle(() =>
      commands.importReadwiseSetOptions({
        rootFolder: input.rootFolder ?? null,
        folderLayout: input.folderLayout ?? null,
        categories: categories
          ? {
              books: categories.books ?? null,
              articles: categories.articles ?? null,
              tweets: categories.tweets ?? null,
              podcasts: categories.podcasts ?? null,
              supplementals: categories.supplementals ?? null
            }
          : null,
        cadence: input.cadence ?? null,
        readerDocuments: input.readerDocuments ?? null,
        readerFullText: input.readerFullText ?? null,
        journalHighlights: input.journalHighlights ?? null
      })
    )
  },

  cancel: () =>
    settle(async () => {
      await commands.importReadwiseCancel()
      return done
    }),

  /** Re-import: the note's Readwise section is written again from the full book. */
  reimportBook: (input: ReadwiseBookCommandInput) =>
    settle(async () => {
      await commands.importReadwiseReimportBook(input.noteId)
      return done
    }),

  /** Refresh book info: the Readwise fields, the cover and the missing tags. */
  refreshBook: (input: ReadwiseBookCommandInput) =>
    settle(async () => {
      await commands.importReadwiseRefreshBook(input.noteId)
      return done
    }),

  listDeleted: () =>
    settle(async (): Promise<{ books: ReadwiseDeletedBook[] }> => ({
      books: await commands.importReadwiseListDeleted()
    })),

  /** Exactly one of `readwiseBookId` or `readerDocumentId`. */
  restoreBook: (input: ReadwiseRestoreBookInput) =>
    settle(async () => {
      await commands.importReadwiseRestoreBook(
        input.readwiseBookId ?? null,
        input.readerDocumentId ?? null
      )
      return done
    }),

  ackErrorToast: () => settle(async () => ({ first: await commands.importReadwiseAckErrorToast() }))
}

/** `import:readwise:status-changed`: the page reads the status again. */
export function onReadwiseStatusChanged(callback: () => void): () => void {
  return subscribeToEvent(events.importReadwiseStatusChangedEvent, () => callback())
}
