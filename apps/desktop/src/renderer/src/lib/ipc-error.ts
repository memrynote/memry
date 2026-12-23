import { getI18n } from 'react-i18next'
import {
  VAULT_LOCKED_FOLDER_MESSAGE,
  VAULT_LOCKED_NOTE_MESSAGE
} from '@memry/contracts/vault-locks-api'

const I18N_KEY_PREFIX = 'errors:'

/**
 * Lock refusals carry fixed English text because agents relay it verbatim
 * (#2606); the app shows it in the user's language.
 */
const FIXED_MESSAGE_KEYS = new Map<string, string>([
  [VAULT_LOCKED_NOTE_MESSAGE, 'errors:vaultLock.noteReadOnly'],
  [VAULT_LOCKED_FOLDER_MESSAGE, 'errors:vaultLock.folderReadOnly']
])

/**
 * The text of a Tauri command's failure, by its `code`, for the failures the user acts on. The
 * Rust message stays English for the logs.
 */
const COMMAND_CODE_KEYS = new Map<string, string>([
  ['canvas_write_refused', 'common:canvas.actionFailed'],
  ['frontmatter_failed', 'errors:note.invalidFrontmatter'],
  ['linking_account_mismatch', 'errors:auth.linkAccountMismatch'],
  ['linking_code_inactive', 'errors:auth.linkCodeInactive'],
  ['linking_code_taken', 'errors:auth.linkCodeTaken'],
  ['linking_secret_invalid', 'errors:auth.linkSecretInvalid'],
  ['linking_session_expired', 'errors:auth.linkCodeExpired'],
  ['invalid_title', 'errors:note.invalidTitle'],
  ['note_body_not_pulled', 'errors:property.noteNotPulled'],
  ['note_excluded', 'errors:note.excluded'],
  ['note_edit_kept', 'errors:property.noteChanged'],
  ['note_not_representable', 'errors:property.setFailed'],
  ['note_too_large_to_sync', 'errors:note.tooLargeToSync'],
  ['property_exists', 'errors:property.alreadyExists'],
  ['property_not_found', 'errors:property.notFound'],
  ['property_option_exists', 'errors:property.optionExists'],
  ['property_definitions_unreadable', 'errors:property.definitionsFileUnreadable'],
  ['property_definitions_write_failed', 'errors:property.definitionsFileWriteFailed'],
  ['template_name_taken', 'errors:template.nameTaken']
])

const COMMAND_KEYS = new Set(COMMAND_CODE_KEYS.values())

const IPC_PREFIX_PATTERNS = [
  /^Error occurred in handler for ['"][^'"]+['"]:\s*(?:Error:\s*)?/i,
  /^Error invoking remote method ['"][^'"]+['"]:\s*(?:Error:\s*)?/i,
  /^Error:\s*/i
]

function stripKnownPrefixes(message: string): string {
  let current = message.trim()
  let changed = true

  while (changed && current.length > 0) {
    changed = false
    for (const pattern of IPC_PREFIX_PATTERNS) {
      const next = current.replace(pattern, '').trim()
      if (next !== current) {
        current = next
        changed = true
      }
    }
  }

  return current
}

/**
 * An IPC failure envelope carried across a `throw`.
 *
 * Main-process handlers localize their `error` string before returning it, so
 * that string is display text and cannot be used as a branch condition — a
 * pattern match over it only ever matches in English (issue #1202). This keeps
 * the handler's machine-readable `code` attached to the error so callers that
 * need to react differently can, while callers that only render the message are
 * unaffected: it is a plain `Error` with one extra field.
 */
export class IpcFailureError extends Error {
  readonly code: string | undefined

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'IpcFailureError'
    this.code = code
  }
}

/** The machine-readable code an IPC failure carried, if it carried one. */
export function getIpcErrorCode(error: unknown): string | undefined {
  return error instanceof IpcFailureError ? error.code : undefined
}

/**
 * Turn an IPC command's failure envelope back into a thrown error.
 *
 * `withErrorHandler` resolves a failed command as `{ success: false, error }`
 * rather than rejecting, so a caller that feeds the response straight into its
 * success path crashes on a missing property and shows that crash instead of
 * the handler's real message. Run every envelope-returning response through
 * this first; the thrown message is display text (often an `errors:` key) for
 * {@link extractErrorMessage}.
 */
export function unwrapIpcResult<T>(
  result: T | { success: false; error?: string },
  fallback: string
): T {
  if (result && typeof result === 'object' && (result as { success?: boolean }).success === false) {
    throw new Error((result as { error?: string }).error || fallback)
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the envelope check above proved `result` is not the failure shape, so it is the caller's T
  return result as T
}

/**
 * The rejection of a Tauri command: the serialized `CommandError` of the Rust side, a plain
 * object rather than an `Error`.
 */
function isCommandError(error: unknown): error is { kind: string; code: string; message: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    typeof error.kind === 'string' &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  )
}

/** The `code` of a rejected Tauri command, or undefined for any other failure. */
export function commandErrorCode(error: unknown): string | undefined {
  return isCommandError(error) ? error.code : undefined
}

/**
 * The fixed English text of a lock refusal, for callers that hand the message
 * to an agent rather than to the user; null for any other failure. Agents use
 * this so the model reads the same text in every locale (#2606).
 */
export function getVaultLockRefusal(error: unknown): string | null {
  let raw = ''
  if (error instanceof Error || isCommandError(error)) raw = error.message
  else if (typeof error === 'string') raw = error
  const message = stripKnownPrefixes(raw)
  return FIXED_MESSAGE_KEYS.has(message) ? message : null
}

function rawMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (!isCommandError(error)) return ''
  return COMMAND_CODE_KEYS.get(error.code) ?? error.message
}

/**
 * The display text of a failure. `values` fills the placeholders of the text a command code
 * names, such as the property name of `errors:property.notFound`.
 */
export function extractErrorMessage(
  error: unknown,
  fallback = 'Something went wrong',
  values?: Record<string, string>
): string {
  const raw = rawMessage(error)
  if (!raw) return fallback

  const stripped = stripKnownPrefixes(raw)
  if (!stripped) return fallback
  const message = FIXED_MESSAGE_KEYS.get(stripped) ?? stripped

  if (message.startsWith(I18N_KEY_PREFIX) || COMMAND_KEYS.has(message)) {
    const translated = getI18n()?.t(message, values)
    if (typeof translated === 'string' && translated !== message) return translated
  }

  return message
}
