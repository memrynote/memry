import type { AllFeatureItem } from './all-features-data'

export const BOOKMARK_FREQUENTLY_USED_ITEMS_GUIDE = {
  id: 'bookmarks',
  title: 'Bookmarks',
  description: 'Pin frequent notes, folders, tags and tasks to the sidebar and Home dashboard.',
  pillar: 'workspace',
  guide: '/features/bookmark-frequently-used-items'
} satisfies AllFeatureItem

export const CHECK_WHETHER_A_NOTE_HAS_SYNCED_GUIDE = {
  id: 'check-whether-a-note-has-synced',
  title: 'Check whether a note has synced',
  description:
    'Read the Sync line on a desktop note and check whether the exact edit arrived on another device.',
  pillar: 'privacy',
  guide: '/features/check-whether-a-note-has-synced'
} satisfies AllFeatureItem

export const CHOOSE_VAULTS_TO_DOWNLOAD_GUIDE = {
  id: 'choose-which-vaults-to-download-on-a-new-device',
  title: 'Choose which vaults to download on a new device',
  description: 'Open one synced vault first and download the others on demand.',
  pillar: 'privacy',
  guide: '/features/choose-which-vaults-to-download-on-a-new-device'
} satisfies AllFeatureItem

export const IMPORT_FROM_HTML_GUIDE = {
  id: 'import-from-html',
  title: 'Import from HTML',
  description:
    'Turn local HTML pages into notes with copied images and links between imported pages.',
  pillar: 'privacy',
  guide: '/features/import-from-html'
} satisfies AllFeatureItem

export const IMPORT_FROM_MARKDOWN_GUIDE = {
  id: 'import-from-markdown',
  title: 'Import from Markdown',
  description: 'Copy Markdown notes, nested folders and referenced media into your current vault.',
  pillar: 'privacy',
  guide: '/features/import-from-markdown'
} satisfies AllFeatureItem

export const IMPORT_FROM_ONENOTE_GUIDE = {
  id: 'import-from-onenote',
  title: 'Import from OneNote',
  description: 'Sign in with Microsoft and copy selected OneNote sections into your vault.',
  pillar: 'privacy',
  guide: '/features/import-from-onenote'
} satisfies AllFeatureItem

export const OPEN_AN_EXISTING_FOLDER_AS_A_VAULT_GUIDE = {
  id: 'open-an-existing-folder-as-a-vault',
  title: 'Open an existing folder as a vault',
  description: 'Open a folder of Markdown notes where it is and find its files in MemryNote.',
  pillar: 'privacy',
  guide: '/features/open-an-existing-folder-as-a-vault'
} satisfies AllFeatureItem
