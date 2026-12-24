import { APPLE_JOURNAL_ENHANCEMENTS } from './enhancements-apple-journal'
import { CLOUD_ENHANCEMENTS } from './enhancements-cloud'
import { EXTRA_ENHANCEMENTS } from './enhancements-extra'
import { LOCAL_ENHANCEMENTS } from './enhancements-local'
import { OUTLINER_PRIVACY_ENHANCEMENTS } from './enhancements-outliner-privacy'
import type { AlternativeEnhancement, AlternativeKey, CompareCategory } from './types'

export const ALTERNATIVE_ENHANCEMENTS: Record<AlternativeKey, AlternativeEnhancement> = {
  ...LOCAL_ENHANCEMENTS,
  ...CLOUD_ENHANCEMENTS,
  ...APPLE_JOURNAL_ENHANCEMENTS,
  ...OUTLINER_PRIVACY_ENHANCEMENTS,
  ...EXTRA_ENHANCEMENTS
}

export const COMPARE_CATEGORIES: readonly {
  readonly id: CompareCategory
  readonly label: string
}[] = [
  { id: 'all', label: 'All 19 apps' },
  { id: 'local-markdown', label: 'Local Markdown' },
  { id: 'cloud-workspace', label: 'Cloud workspaces' },
  { id: 'apple-daily', label: 'Apple & daily' },
  { id: 'privacy-encrypted', label: 'Encrypted notes' },
  { id: 'outliner-visual', label: 'Outliners & canvas' }
]

export const HUB_BLURBS: Record<AlternativeKey, string> = {
  obsidianAlternative:
    'memrynote keeps the local Markdown vault, wiki-links, and backlinks Obsidian users already know, but ships tasks, a calendar, a daily journal, and an inbox as native features instead of community plugins. The app is free on your device; end-to-end encrypted sync is an optional plan from $4/mo.',
  notionAlternative:
    'Notion stores your pages on its servers, where staff can technically read them. memrynote keeps every note as a plain Markdown file on your device and encrypts sync with XChaCha20-Poly1305, so the server only ever holds your notes as ciphertext.',
  noteplanAlternative:
    "NotePlan's daily-notes and task-backlink workflow is built around Apple platforms and leans on iCloud for sync. memrynote brings the same daily-notes flow to Windows and Linux too, with zero-knowledge encrypted sync that isn't tied to iCloud.",
  capacitiesAlternative:
    'Capacities organizes knowledge as typed objects in a cloud database. memrynote keeps notes as plain Markdown files on your disk, works fully offline, and ships a dedicated task system with Kanban, list, and calendar views that Capacities does not natively include.',
  evernoteAlternative:
    "Evernote's free tier caps you at 50 notes on one device and stores everything in its own ENML format. memrynote's local vault is free forever with no note limit, imports .enex directly into plain .md files, and adds built-in tasks, a calendar, and a daily journal.",
  logseqAlternative:
    'Both memrynote and Logseq store notes as local Markdown with wiki-links and backlinks. The difference is scope and editing model: memrynote is document-first rather than block-first, and ships tasks, a calendar, an inbox, and encrypted sync natively.',
  anytypeAlternative:
    'memrynote and Anytype share a local-first, end-to-end encrypted foundation, but Anytype stores content in a proprietary object database only its own app can read. memrynote notes are plain Markdown files any editor can open, plus built-in tasks, a calendar, and a journal with no object types to configure.',
  appleNotesAlternative:
    'Apple Notes is polished but Apple-only, stores notes in a proprietary format, and offers only basic checklists. memrynote runs on Windows and Linux too, imports Apple Notes directly into plain Markdown files you own, and adds real task management, a calendar, and a daily journal.',
  bearAlternative:
    "Bear is a beautiful writing app, but it's Apple-only and keeps notes in its own database. memrynote runs natively on Windows and Linux too, imports .bear2bk backups into plain Markdown files you own, and adds task management, a calendar, and a daily journal.",
  roamAlternative:
    'Roam Research requires a paid subscription from day one and stores your graph in its own cloud. memrynote is free for local use, stores notes as plain Markdown files, and starts encrypted sync at $4/mo yearly — though Roam still leads on block references and datalog queries.',
  onenoteAlternative:
    'OneNote notebooks live in OneDrive, where Microsoft can technically read them. memrynote imports OneNote directly into plain Markdown files, encrypts every note on your device before it reaches a server, and replaces OneNote-plus-To-Do-plus-Outlook with one integrated workspace.',
  upnoteAlternative:
    "UpNote keeps notes in its own database until you export them, and syncs without end-to-end encryption. memrynote's notes are already plain .md files on your disk, sync is zero-knowledge encrypted, and tasks, a calendar, and a journal are built in.",
  joplinAlternative:
    "Joplin and memrynote share an open-source, end-to-end encrypted Markdown foundation. memrynote's edge is plain human-named .md files and consolidation — a built-in calendar, daily journal, and inbox — though Joplin still syncs to more third-party backends like Dropbox and WebDAV.",
  googleKeepAlternative:
    'Google Keep is built for color-coded sticky notes inside your Google account, not a second brain. memrynote imports Google Takeout into Markdown notes with wiki-links, full task projects, a calendar, and a daily journal, all encrypted end-to-end.',
  tanaAlternative:
    "Tana structures your workspace with supertags in a proprietary cloud graph that isn't end-to-end encrypted. memrynote stores each note as a portable Markdown file, encrypts sync so the server never reads your content, and ships tasks, a calendar, a journal, and local Whisper voice notes with no schema to design first.",
  heptabaseAlternative:
    "Heptabase's infinite whiteboard is built for spatial thinking, but your cards live in a proprietary cloud format. memrynote pairs a live canvas (.excalidraw) with a complete daily workspace — Markdown notes, tasks, a calendar, and a journal — stored as files you own and synced end-to-end encrypted.",
  standardNotesAlternative:
    'Standard Notes and memrynote both encrypt everything before it syncs and publish their source. memrynote keeps the working copy of each note as a plain Markdown file in your own folder, includes full Markdown free locally, and adds task projects, a calendar, and a daily journal.',
  notesnookAlternative:
    'Notesnook and memrynote share an open-source, end-to-end encrypted foundation. memrynote stores notes as plain Markdown files you can open in any editor, and brings tasks, a calendar, a daily journal, and a capture inbox into the same encrypted vault.',
  dayOneAlternative:
    'Day One centres on Apple and mobile devices plus the web. memrynote is a native journal for macOS, Windows, and Linux that writes one end-to-end encrypted Markdown file per day, right next to your notes, tasks, and calendar.'
}

function isAlternativeKey(key: string): key is AlternativeKey {
  return Object.prototype.hasOwnProperty.call(ALTERNATIVE_ENHANCEMENTS, key)
}

export function getAlternativeEnhancement(pageKey: string): AlternativeEnhancement {
  if (!isAlternativeKey(pageKey)) {
    throw new Error(`Missing V2 alternative enhancement for ${pageKey}`)
  }
  return ALTERNATIVE_ENHANCEMENTS[pageKey]
}

export function getHubBlurb(pageKey: string): string {
  if (!isAlternativeKey(pageKey)) {
    throw new Error(`Missing compare hub blurb for ${pageKey}`)
  }
  return HUB_BLURBS[pageKey]
}
