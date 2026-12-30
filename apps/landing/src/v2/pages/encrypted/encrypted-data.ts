export interface ServerRow {
  readonly title: string
  readonly detail?: string
}

// What the sync server holds in readable form. Item ids are sent in the clear
// (docs/protocol/04-record-envelope.md §4.6), and tag and folder ids are their
// names and paths (docs/protocol/13-payload-schemas.md §13.6).
export const ENCRYPTED_SERVER_SEES: readonly ServerRow[] = [
  { title: 'Your account email and the devices you linked' },
  {
    title: 'Each item’s id, type, size and change time',
    detail: 'Note, task, journal day and so on, plus which device signed it'
  },
  {
    title: 'Your tag names and folder paths',
    detail: 'Sync uses them as item ids'
  },
  {
    title: 'How much storage you use',
    detail: 'So your plan’s limit works'
  }
]

export const ENCRYPTED_SERVER_CANNOT_READ: readonly string[] = [
  'Note titles and bodies',
  'Journal entries',
  'Tasks, projects and every task field',
  'Properties and their values',
  'Attachments, such as PDFs and images',
  'Vault names and Agent Chat conversations'
]

export interface FallsShortItem {
  readonly num: string
  readonly title: string
  readonly text: string
}

export const ENCRYPTED_FALLS_SHORT: readonly FallsShortItem[] = [
  {
    num: '01',
    title: 'Notes are not encrypted on disk.',
    text: 'They are plain Markdown so any editor can open them. Turn on FileVault on a Mac, BitLocker on Windows, or LUKS on Linux.'
  },
  {
    num: '02',
    title: 'We cannot reset your recovery phrase.',
    text: 'Lose it and every signed-in device, and nobody can decrypt your synced notes again. The files on your computer stay readable.'
  },
  {
    num: '03',
    title: 'Some metadata is visible.',
    text: 'The server sees tag names, folder paths, item sizes and change times, as listed above.'
  },
  {
    num: '04',
    title: 'No self-hosted sync yet.',
    text: 'Sync runs only through our hosted service. A self-hosted sync server is planned, not available.'
  },
  {
    num: '05',
    title: 'Sync is paid.',
    text: 'The app is free on your device. Sync starts at $4 a month billed yearly, or $5 month to month.'
  },
  {
    num: '06',
    title: 'Desktop first.',
    text: 'The iPhone app is in TestFlight beta; iPad support is in development. There is no Android or web app, and no sharing between accounts.'
  }
]

export const ENCRYPTED_NOTES_FAQ = [
  {
    question: 'Is memrynote end-to-end encrypted?',
    answer:
      'Yes. Sync is always end-to-end encrypted. Notes, journal entries, tasks, and attachments are encrypted on your device with XChaCha20-Poly1305 before upload, and the server stores only ciphertext plus the metadata it needs to route it.'
  },
  {
    question: 'Can memrynote read my notes?',
    answer:
      'No. The keys that decrypt your notes come from your recovery phrase and stay on your devices. The server can see item IDs, types, sizes, change times, tag names, and folder paths, but not the content of any note.'
  },
  {
    question: 'What happens if I lose my recovery phrase?',
    answer:
      'While one of your devices is still signed in, you can keep using it, and on a sync plan you can link new devices from it. If you lose the phrase and every signed-in device, nobody can decrypt your synced data, including us. The Markdown files on your computer stay readable.'
  },
  {
    question: 'Do I need an account to use memrynote?',
    answer:
      'No. The app is free on your computer with no account, and nothing leaves your device. You need an account and a paid plan only for sync between devices.'
  },
  {
    question: 'Are my notes encrypted on my computer?',
    answer:
      'No. Notes are plain Markdown files so any editor can open them. Protect them with your system disk encryption, such as FileVault, BitLocker, or LUKS.'
  },
  {
    question: 'Is memrynote open source?',
    answer:
      'Yes. The code, including the sync server, is public at github.com/memrynote/memry under AGPL-3.0, so you can check how encryption works.'
  }
] as const
