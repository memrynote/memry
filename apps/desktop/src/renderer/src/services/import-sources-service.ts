import type {
  AppleNotesCheckUnlockInput,
  AppleNotesCheckUnlockResult,
  AppleNotesFoldersInput,
  AppleNotesFoldersResult,
  OneNoteAuthStatusResult,
  OneNoteNotebooksResult
} from '@memry/contracts/import-channels'
import { commands } from '../../../generated/bindings'
import { extractErrorMessage } from '@/lib/ipc-error'

/**
 * The import dialog's Apple Notes and OneNote panels (`import:apple-notes:*` of Electron's
 * `ipc/import-handlers.ts`, `import:onenote:*` of `ipc/onenote-import-handlers.ts`) over their
 * Rust commands, in Electron's shapes: a value on success, `{ success: false, error }` with the
 * command's sentence on failure. Apple Notes reads the picked library; OneNote signs in to
 * Microsoft and lists the account's notebooks, or reports itself not configured in a build
 * without a OneNote client id (`commands/import_sources.rs`).
 */
type Failure = { success: false; error: string }

async function settle<T>(run: () => Promise<T>): Promise<T | Failure> {
  try {
    return await run()
  } catch (error) {
    return { success: false, error: extractErrorMessage(error, '') }
  }
}

export const appleNotesService = {
  folders: (input: AppleNotesFoldersInput): Promise<AppleNotesFoldersResult | Failure> =>
    settle(() => commands.importAppleNotesFolders(input)),
  checkUnlock: (
    input: AppleNotesCheckUnlockInput
  ): Promise<AppleNotesCheckUnlockResult | Failure> =>
    settle(() => commands.importAppleNotesCheckUnlock(input))
}

export const onenoteService = {
  status: (): Promise<OneNoteAuthStatusResult | Failure> =>
    settle(() => commands.importOnenoteStatus()),
  connect: (): Promise<OneNoteAuthStatusResult | Failure> =>
    settle(() => commands.importOnenoteConnect()),
  disconnect: (): Promise<{ success: true } | Failure> =>
    settle(async () => {
      await commands.importOnenoteDisconnect()
      return { success: true as const }
    }),
  notebooks: (): Promise<OneNoteNotebooksResult | Failure> =>
    settle(() => commands.importOnenoteNotebooks())
}
