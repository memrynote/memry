/**
 * Notes IPC Channel Constants
 *
 * Extracted from ipc-channels.ts so that file stays under the repo's
 * 800-line ceiling. Re-exported from ipc-channels.ts for backward
 * compatibility; consumers can keep importing from either path.
 *
 * This file has NO dependencies (no Zod, etc.) so it can be safely
 * imported in preload context.
 *
 * @module shared/notes-channels
 */

export const NotesChannels = {
  invoke: {
    /** Create a new note */
    CREATE: 'notes:create',
    /** Get a note by ID */
    GET: 'notes:get',
    /** Get a note by path */
    GET_BY_PATH: 'notes:get-by-path',
    /** Update note content/metadata */
    UPDATE: 'notes:update',
    /** Rename a note (changes filename) */
    RENAME: 'notes:rename',
    /** Move note to different folder */
    MOVE: 'notes:move',
    /** Delete a note */
    DELETE: 'notes:delete',
    /** Task ids carried as `{task:<id>}` lines by notes about to be deleted */
    GET_CARRIED_TASKS: 'notes:get-carried-tasks',
    /** List notes with filtering */
    LIST: 'notes:list',
    /** Get all tags used in notes */
    GET_TAGS: 'notes:get-tags',
    /** Get note links (outgoing and incoming) */
    GET_LINKS: 'notes:get-links',
    /** Nearest notes by local embedding, excluding already-linked notes */
    GET_SIMILAR: 'notes:get-similar',
    /** Tags carried by a note's nearest neighbours */
    GET_TAG_SUGGESTIONS: 'notes:get-tag-suggestions',
    /** Group notes by local embedding similarity */
    CLUSTER: 'notes:cluster',
    /** Get folder structure */
    GET_FOLDERS: 'notes:get-folders',
    /** Create a new folder */
    CREATE_FOLDER: 'notes:create-folder',
    /** Rename a folder */
    RENAME_FOLDER: 'notes:rename-folder',
    /** The refusal a folder delete would meet, with nothing deleted */
    CHECK_FOLDER_DELETE: 'notes:check-folder-delete',
    /** Delete a folder (recursive) */
    DELETE_FOLDER: 'notes:delete-folder',
    /** Check if note exists */
    EXISTS: 'notes:exists',
    /** Open note in external editor */
    OPEN_EXTERNAL: 'notes:open-external',
    /** Reveal note in file explorer */
    REVEAL_IN_FINDER: 'notes:reveal-in-finder',
    /** Reveal a folder itself (not its parent) in the OS file manager */
    REVEAL_FOLDER_IN_FINDER: 'notes:reveal-folder-in-finder',
    /** Get all property definitions (T017) */
    GET_PROPERTY_DEFINITIONS: 'notes:get-property-definitions',
    /** Count the notes that use each property, and those whose value its type cannot show */
    GET_PROPERTY_USAGE: 'notes:get-property-usage',
    /** List the notes that use one property */
    LIST_NOTES_WITH_PROPERTY: 'notes:list-notes-with-property',
    /** Create a property definition (T018) */
    CREATE_PROPERTY_DEFINITION: 'notes:create-property-definition',
    /** Update a property definition */
    UPDATE_PROPERTY_DEFINITION: 'notes:update-property-definition',
    /** Ensure a property definition exists (creates with defaults if missing) */
    ENSURE_PROPERTY_DEFINITION: 'notes:ensure-property-definition',
    /** Add an option to a select/multiselect property definition */
    ADD_PROPERTY_OPTION: 'notes:add-property-option',
    /** Add an option to a status property definition within a category */
    ADD_STATUS_OPTION: 'notes:add-status-option',
    /** Remove an option from a property definition */
    REMOVE_PROPERTY_OPTION: 'notes:remove-property-option',
    /** Rename an option in a property definition */
    RENAME_PROPERTY_OPTION: 'notes:rename-property-option',
    /** Update an option's color in a property definition */
    UPDATE_OPTION_COLOR: 'notes:update-option-color',
    /** Delete an entire property definition */
    DELETE_PROPERTY_DEFINITION: 'notes:delete-property-definition',
    /** Toggle whether a date property's value shows on the calendar (vault-wide) */
    SET_CALENDAR_PROPERTY_VISIBILITY: 'notes:set-calendar-property-visibility',
    /** List property names currently enabled to show on the calendar */
    GET_CALENDAR_PROPERTY_NAMES: 'notes:get-calendar-property-names',
    /** Upload an attachment to a note (T070) */
    UPLOAD_ATTACHMENT: 'notes:upload-attachment',
    /** List attachments for a note */
    LIST_ATTACHMENTS: 'notes:list-attachments',
    /** Delete an attachment */
    DELETE_ATTACHMENT: 'notes:delete-attachment',
    /** Resolve an attachment block's url to its on-disk path + stored filename */
    ATTACHMENT_RESOLVE: 'notes:attachment-resolve',
    /** Reveal an attachment in the OS file manager */
    ATTACHMENT_REVEAL_IN_FINDER: 'notes:attachment-reveal-in-finder',
    /** Open an attachment with the OS default app */
    ATTACHMENT_OPEN_EXTERNAL: 'notes:attachment-open-external',
    /** Rename an attachment on disk, keeping its nanoid prefix and extension */
    ATTACHMENT_RENAME: 'notes:attachment-rename',
    /** Every attachment stored anywhere in the vault, for the "insert existing" picker */
    LIST_VAULT_ATTACHMENTS: 'notes:list-vault-attachments',
    /** Block props for embedding an attachment another note already stores */
    INSERT_EXISTING_ATTACHMENT: 'notes:insert-existing-attachment',
    /** Copy an image at an http(s) URL into a note's attachments folder */
    DOWNLOAD_ATTACHMENT_FROM_URL: 'notes:download-attachment-from-url',
    /** Point a pasted block's attachment ref at the receiving note, copying across vaults */
    ADOPT_PASTED_ATTACHMENT: 'notes:adopt-pasted-attachment',
    /** Get folder config (template settings) */
    GET_FOLDER_CONFIG: 'notes:get-folder-config',
    /** Set folder config (template settings) */
    SET_FOLDER_CONFIG: 'notes:set-folder-config',
    /** Get resolved folder template (with inheritance) */
    GET_FOLDER_TEMPLATE: 'notes:get-folder-template',
    /** Export note as PDF (T106) */
    EXPORT_PDF: 'notes:export-pdf',
    /** Export note as HTML (T108) */
    EXPORT_HTML: 'notes:export-html',
    /** Get version history for a note (T114) */
    GET_VERSIONS: 'notes:get-versions',
    /** Get a specific version/snapshot (T114) */
    GET_VERSION: 'notes:get-version',
    /** Restore a note from a version (T114) */
    RESTORE_VERSION: 'notes:restore-version',
    /** Delete a specific version (T114) */
    DELETE_VERSION: 'notes:delete-version',
    /** Get note positions in a folder */
    GET_POSITIONS: 'notes:get-positions',
    /** Get all note positions */
    GET_ALL_POSITIONS: 'notes:get-all-positions',
    /** Reorder notes in a folder */
    REORDER: 'notes:reorder',
    /** Get file metadata by ID (for non-markdown files) */
    GET_FILE: 'notes:get-file',
    /** Resolve a WikiLink target by title (returns note or file metadata) */
    RESOLVE_BY_TITLE: 'notes:resolve-by-title',
    /** Resolve a batch of WikiLink titles in one call (broken-link detection) */
    RESOLVE_TITLES: 'notes:resolve-titles',
    /** Resolve a WikiLink target, heading half and all (`Note#Heading`) */
    RESOLVE_WIKI_TARGET: 'notes:resolve-wiki-target',
    /** Get preview data for a WikiLink hover card */
    PREVIEW_BY_TITLE: 'notes:preview-by-title',
    /** Import files from external paths into the vault */
    IMPORT_FILES: 'notes:import-files',
    /** Open a file dialog to select files for import */
    SHOW_IMPORT_DIALOG: 'notes:show-import-dialog',
    /** Toggle local-only flag (excludes note from sync) */
    SET_LOCAL_ONLY: 'notes:set-local-only',
    /** Get count of local-only notes */
    GET_LOCAL_ONLY_COUNT: 'notes:get-local-only-count',
    /** Apply a template to an existing note (replaces body; optionally merges metadata) */
    APPLY_TEMPLATE: 'notes:apply-template',
    /** Put back the empty body a tag template filled, if it is still untouched */
    UNDO_TAG_TEMPLATE: 'notes:undo-tag-template',
    EDIT_ALIASES: 'notes:edit-aliases',
    /** Notes that mention a note's title or alias without linking to it */
    GET_UNLINKED_MENTIONS: 'notes:get-unlinked-mentions',
    /** Turn one unlinked mention into a wiki link */
    LINK_MENTION: 'notes:link-mention',
    /** Append markdown to the end of an existing note's body (block "Move to") */
    APPEND_BLOCKS: 'notes:append-blocks',
    /** Append markdown to the end of a journal day, creating the day (block "Move to journal day") */
    APPEND_BLOCKS_TO_JOURNAL: 'notes:append-blocks-to-journal',
    /** Open a large-file-class file for read-only streaming */
    LARGE_FILE_OPEN: 'notes:large-file-open',
    /** Read one window of lines from an open large-file session */
    LARGE_FILE_READ_LINES: 'notes:large-file-read-lines',
    /** Release an open large-file session and its file handle */
    LARGE_FILE_CLOSE: 'notes:large-file-close',
    /** Find every occurrence of a literal query inside an open large file */
    LARGE_FILE_SEARCH: 'notes:large-file-search'
  },
  events: {
    /** Progress, completion or failure of a large file's line-offset scan */
    LARGE_FILE_INDEX: 'notes:large-file-index',
    /** Partial hit count of an in-file search still crossing the file */
    LARGE_FILE_SEARCH_PROGRESS: 'notes:large-file-search-progress',
    /** Note was created (externally or internally) */
    CREATED: 'notes:created',
    /** Note was updated */
    UPDATED: 'notes:updated',
    /** Note was deleted */
    DELETED: 'notes:deleted',
    /** Note was renamed */
    RENAMED: 'notes:renamed',
    /** Note was moved */
    MOVED: 'notes:moved',
    /** External change detected */
    EXTERNAL_CHANGE: 'notes:external-change',
    LINKS_CHANGED: 'notes:links-changed',
    /** Folder config (icon, etc.) was updated via sync */
    FOLDER_CONFIG_UPDATED: 'notes:folder-config-updated'
  }
} as const

export type NotesInvokeChannel = (typeof NotesChannels.invoke)[keyof typeof NotesChannels.invoke]
export type NotesEventChannel = (typeof NotesChannels.events)[keyof typeof NotesChannels.events]
