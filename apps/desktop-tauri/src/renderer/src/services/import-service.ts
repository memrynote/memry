import type {
  ImportCancelInput,
  ImportProgressEvent,
  ImportStartInput,
  ImportStartResponse,
  ImportSummaryResult
} from '@memry/contracts/import-channels'
import { commands, events, type Value } from '../../../generated/bindings'
import { extractErrorMessage } from '@/lib/ipc-error'
import { subscribeToEvent } from './tauri-event'

/**
 * An import run (`import:start`, `import:cancel`, `import:progress` of Electron's
 * `ipc/import-handlers.ts`) over the `import_start` and `import_cancel` commands. Rust leaves a
 * missing field out of the payload, never `null`, so the summary and progress keep the
 * contract's shapes.
 */
export const importService = {
  /** Resolves with the summary, or Electron's `{ success: false, error }` for a failed run. */
  start: async (input: ImportStartInput): Promise<ImportStartResponse> => {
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
  cancel: async (input: ImportCancelInput): Promise<{ success: true }> => {
    await commands.importCancel(input)
    return { success: true }
  }
}

/** Every run's progress; a caller keeps the events of its own `importId`. */
export function onImportProgress(callback: (event: ImportProgressEvent) => void): () => void {
  return subscribeToEvent(events.importProgressEvent, (event) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `summary` differs (`| null`), and Rust omits a None field
    callback(event as ImportProgressEvent)
  )
}
