import type {
  ImporterMeta,
  ImportCancelInput,
  ImportPickFilesInput,
  ImportPickFilesResult,
  ImportPreview,
  ImportPreviewInput,
  ImportPreviewResponse,
  ImportProgressEvent,
  ImportStartInput,
  ImportStartResponse,
  ImportSummaryResult
} from '@memry/contracts/import-channels'
import { commands, events, type Value, type VaultWrite } from '../../../generated/bindings'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { subscribeToEvent } from './tauri-event'

const log = createLogger('ImportService')

/**
 * The importer catalog and an import run (`import:list`, `import:pick-files`, `import:start`,
 * `import:cancel`, `import:progress` of Electron's `ipc/import-handlers.ts`) over the
 * `import_list`, `import_pick_files`, `import_start` and `import_cancel` commands. A run reads only what the picker returned. Rust leaves a missing
 * field out of the payload, never `null`, so the summary and progress keep the contract's shapes.
 */
export const importService = {
  list: async (): Promise<ImporterMeta[]> =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the optional `fileSpec` fields differ (`| null`), and Rust omits a None field
    (await commands.importList()) as ImporterMeta[],
  /** Never rejects: a failed picker answers Electron's `{ success: false, error }`. */
  pickFiles: async (
    input: ImportPickFilesInput
  ): Promise<ImportPickFilesResult | { success: false; error: string }> => {
    try {
      return await commands.importPickFiles({
        label: input.label,
        extensions: input.extensions,
        allowMultiple: input.allowMultiple ?? null,
        directory: input.directory ?? null,
        defaultPath: input.defaultPath ?? null,
        message: input.message ?? null
      })
    } catch (error) {
      log.warn('Picking import files failed', { error })
      return { success: false, error: extractErrorMessage(error) }
    }
  },
  /** Resolves with the summary, or Electron's `{ success: false, error }` for a failed run. */
  start: async (input: VaultWrite<ImportStartInput>): Promise<ImportStartResponse> => {
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `skippedReasons` differs (`| null`), and Rust omits a None field
      const summary = (await commands.importStart({
        ...input,
        // The options are the dialog's JSON (`ImportStartSchema` reads them as a record).
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the dialog's options are JSON values
        options: (input.options ?? null) as Record<string, Value> | null
      })) as ImportSummaryResult
      return { success: true, summary }
    } catch (error) {
      return { success: false, error: extractErrorMessage(error) }
    }
  },
  /** Never rejects: a failed cancel answers Electron's `{ success: false, error }`. */
  cancel: async (
    input: ImportCancelInput
  ): Promise<{ success: true } | { success: false; error: string }> => {
    try {
      await commands.importCancel(input)
      return { success: true }
    } catch (error) {
      log.warn('Cancelling the import failed', { importId: input.importId, error })
      return { success: false, error: extractErrorMessage(error) }
    }
  },
  /**
   * `import:preview` over `import_preview`: what a run of the picked paths would import. Resolves
   * with Electron's `{ success: true, preview }`, or `{ success: false, error }` for a refused
   * or failed preview. `cancel` with the same `importId` stops it.
   */
  preview: async (input: ImportPreviewInput): Promise<ImportPreviewResponse> => {
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `sampleTitles`, `warnings` and `error` differ (`| null`), and Rust omits a None field
      const preview = (await commands.importPreview({
        ...input,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the dialog's options are JSON values
        options: (input.options ?? null) as Record<string, Value> | null
      })) as ImportPreview
      return { success: true, preview }
    } catch (error) {
      return { success: false, error: extractErrorMessage(error) }
    }
  }
}

/** Every run's progress; a caller keeps the events of its own `importId`. */
export function onImportProgress(callback: (event: ImportProgressEvent) => void): () => void {
  return subscribeToEvent(events.importProgressEvent, (event) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `summary` differs (`| null`), and Rust omits a None field
    callback(event as ImportProgressEvent)
  )
}
