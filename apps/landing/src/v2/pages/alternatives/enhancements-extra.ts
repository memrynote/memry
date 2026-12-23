import type { AlternativeEnhancement } from './types'

export const EXTRA_ENHANCEMENTS: Record<
  'joplinAlternative' | 'noteplanAlternative' | 'googleKeepAlternative' | 'upnoteAlternative',
  AlternativeEnhancement
> = {
  joplinAlternative: {
    key: 'joplinAlternative',
    category: 'privacy-encrypted',
    categoryLabel: 'Encrypted notes',
    heroSubtitle:
      'Same open-source, end-to-end encrypted Markdown foundation — upgraded with plain folder files, native tasks, a calendar, and a daily journal.',
    heroMicrocopy: 'Open source (AGPL-3.0) · Plain .md files in your own folder.',
    matrixSubtitle: 'Two open-source encrypted Markdown apps, compared feature by feature.',
    competitorPriceShort: 'Free · Cloud ~€3/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Joplin.',
    bentoCards: [
      {
        title: 'Readable filenames in your folder.',
        description:
          'Joplin stores notes inside SQLite with opaque IDs until exported. memrynote writes real, human-named .md files straight to disk.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Notes Vault',
          contrastBadge: 'Human-readable filenames',
          entries: [
            { name: 'engineering', meta: '48 items', isFolder: true },
            { name: 'Incident Runbook.md', meta: '5 KB', indent: true, active: true },
            { name: 'Postgres Tuning.md', meta: '3 KB', indent: true },
            { name: 'journal', meta: '190 items', isFolder: true },
            { name: 'attachments', meta: '62 files', isFolder: true }
          ]
        }
      },
      {
        title: 'Modern workspace, zero plugin hunt.',
        description:
          'Kanban task projects, a calendar view, a daily journal, and wiki-links are built in instead of patched together from Joplin plugins.',
        visual: {
          kind: 'project-hub',
          projectName: 'Server Migration',
          accentColor: '#2F78F0',
          progressPercent: 72,
          progressLabel: '8 of 11 done',
          items: [
            { icon: 'task', label: 'Cut over DNS records', meta: 'Fri' },
            { icon: 'note', label: 'Incident Runbook', meta: 'note' },
            { icon: 'event', label: 'Maintenance window', meta: 'Sat 2 AM' },
            { icon: 'file', label: 'network-diagram.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Inbox with clipper, voice & OCR.',
        description:
          'Keep Joplin’s web-clipping habit and add local Whisper voice memos, PDF text search, and a calm triage inbox.',
        visual: {
          kind: 'capture-inbox',
          items: [
            {
              kind: 'clip',
              title: 'SQLite WAL mode deep dive',
              detail: 'Clipped article · clean Markdown',
              badge: 'Clip'
            },
            {
              kind: 'pdf',
              title: 'Q2-invoice-bundle.pdf',
              detail: 'Full-text OCR indexed locally',
              badge: 'PDF'
            },
            {
              kind: 'voice',
              title: 'Standup thoughts (1:14)',
              detail: 'Transcribed on-device with Whisper',
              badge: 'Voice'
            }
          ],
          footer: 'Capture first, file to notes or tasks when ready.'
        }
      },
      {
        title: 'Zero-knowledge sync + open source.',
        description:
          'XChaCha20-Poly1305 encryption, per-device Ed25519 signatures, and AGPL-3.0 code you can inspect yourself.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'ThinkPad Linux',
          rightDevice: 'MacBook Pro',
          cipherSample: 'v7Qr1·bK4mZ9·Px2nW6·cF8t·J0yh3L·eS5dU9·aG1wM·4kBn',
          caption: 'Argon2id + XChaCha20-Poly1305 · AGPL-3.0',
          contrastTag: 'Auditable E2EE'
        }
      }
    ],
    preview: {
      scene: 'inbox',
      eyebrow: 'Web clips, PDFs & voice memos',
      title: 'A modern capture inbox built for local-first workflows.',
      subtitle:
        'Clip pages from Chrome or Firefox, drop in PDFs with local text search, and file items straight into Markdown notes or task projects.',
      caption: 'memrynote Inbox with web clips, voice transcription, and one-click filing'
    },
    detailsSubtitle: 'An honest comparison between two open-source encrypted note apps.',
    honestTradeoff: {
      switchIf: [
        'You want notes stored as normal human-readable .md files in your own folder rather than opaque IDs in SQLite.',
        'You want a cleaner, modern editor with native wiki-links, Kanban task projects, a calendar, and a daily journal.',
        'You want local OCR for PDFs/images and local voice transcription built in.'
      ],
      stayIf: [
        'You must sync via your own WebDAV, Nextcloud, S3, or Dropbox backend today.',
        'You rely heavily on Joplin’s mature Android app right now.',
        'You need Joplin’s plugin ecosystem for specialized Markdown rendering.'
      ]
    },
    competitorPricing: {
      headline: 'Free · Cloud from ~€3/mo',
      summary:
        'Free open-source app with BYO sync (Dropbox, WebDAV, Nextcloud); Joplin Cloud starts around €3/mo.',
      bullets: [
        'AGPL-3.0 desktop, CLI, iOS, and Android apps',
        'Free E2EE sync if you bring your own WebDAV / Nextcloud / Dropbox',
        'Managed Joplin Cloud from ~€2.99/mo (Basic) to ~€5.99/mo (Pro)'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Joplin',
    migrationSteps: [
      {
        title: 'Export Markdown + Front Matter.',
        description:
          'In Joplin, choose File → Export all → MD - Markdown + Front Matter to write clean .md files and resources.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Joplin Export',
          formatLabel: 'MD + Front Matter',
          filename: 'joplin-export-md/',
          status: 'Includes resources/'
        }
      },
      {
        title: 'Import into memrynote.',
        description:
          'Open Settings → Import → Markdown and select your exported folder. Notebooks, tags, dates, and attachments carry over.',
        visual: {
          kind: 'markdown-preview',
          filename: 'engineering/Incident Runbook.md',
          badge: 'tags & dates kept',
          frontmatter: ['tags: [ops, postgres]', 'updated: 2026-08-05'],
          bodyLines: [
            {
              before: 'Check replication lag before running ',
              link: '[[Failover Checklist]]',
              after: '.'
            },
            { before: 'Attach logs from ', link: '[[Postgres Tuning]]', after: '.' }
          ]
        }
      },
      {
        title: 'Sync encrypted across devices.',
        description:
          'Keep your vault purely local for free, or switch on hosted zero-knowledge sync when you want multiple devices.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Every note, task, and attachment is encrypted with XChaCha20-Poly1305 before leaving your machine.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Use “MD - Markdown + Front Matter” (not raw JEX) in Joplin so your titles, tags, and created/updated timestamps stay preserved in standard YAML frontmatter.',
    extraFaqs: [
      {
        question: 'Can memrynote sync to WebDAV or Nextcloud like Joplin?',
        answer:
          'Not natively — memrynote provides its own zero-knowledge end-to-end encrypted sync server. Because your vault is plain Markdown files in a folder on disk, you can still back it up anywhere, while Joplin remains ahead if WebDAV/Nextcloud sync is a hard requirement.'
      }
    ],
    siblingKeys: ['standardNotesAlternative', 'notesnookAlternative', 'obsidianAlternative'],
    finalCta: {
      line1: 'Same open, encrypted values.',
      line2: 'One calm workspace.'
    }
  },

  noteplanAlternative: {
    key: 'noteplanAlternative',
    category: 'apple-daily',
    categoryLabel: 'Apple & daily planning',
    heroSubtitle:
      'Keep the daily-notes, Markdown, tasks, and calendar rhythm — on Windows, Linux, and macOS, with zero-knowledge sync instead of iCloud.',
    heroMicrocopy: 'Built-in NotePlan folder importer · Free on your device.',
    matrixSubtitle: 'Daily notes + tasks + calendar across every desktop OS.',
    competitorPriceShort: 'From ~$7/mo · Apple-only',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from NotePlan.',
    bentoCards: [
      {
        title: 'Mac, Windows, and Linux.',
        description:
          'NotePlan is tied to Apple hardware. memrynote runs natively on your Mac at home and your Windows or Linux machine at work.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'No Apple-only lock-in',
          highlightOs: 'windows-linux',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      },
      {
        title: 'Same daily-notes + schedule flow.',
        description:
          'Write one Markdown page per day with your scheduled events, due tasks, and linked notes right beside the entry.',
        visual: {
          kind: 'journal-day-context',
          dateLabel: 'Thursday, Aug 7',
          filename: 'journal/2026-08-07.md',
          entrySnippet:
            'Wrapped the sync audit early. Moved client deck review to tomorrow afternoon.',
          tasks: [
            { label: 'Send revised timeline to Alex', done: true },
            { label: 'Prepare Friday sprint notes' }
          ],
          eventLabel: '2:00 PM · Architecture sync'
        }
      },
      {
        title: 'Zero-knowledge sync, no iCloud.',
        description:
          'Sync across macOS, Windows, Linux, and iOS beta with XChaCha20-Poly1305 encryption — independent of Apple iCloud.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook Air',
          rightDevice: 'Windows PC',
          cipherSample: 't2Mp8·wR5vK1·Zn9xL4·qB7c·D3fg6H·jY0sW2·uN8kP·5mXv',
          caption: 'Cross-platform E2EE · no iCloud required',
          contrastTag: 'Works off Apple'
        }
      },
      {
        title: 'Free locally, half the sync cost.',
        description:
          'No mandatory $7+/mo subscription just to open your daily planner. Local use is free forever; encrypted sync starts at $4/mo yearly.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/Daily Vault',
          metricValue: '$0',
          metricLabel: 'Forever on your device',
          crossedOut: ['Apple-only', 'iCloud lock-in', 'Mandatory subscription']
        }
      }
    ],
    preview: {
      scene: 'calendar',
      eyebrow: 'Calendar + tasks + daily journal',
      title: 'Time-block your week right next to your Markdown notes.',
      subtitle:
        'See Google Calendar, CalDAV, local events, due tasks, and daily journal entries together in one week or day view.',
      caption: 'memrynote Calendar week view combining scheduled events and due tasks'
    },
    detailsSubtitle: 'Keeping NotePlan’s daily planning habit without the Apple-only wall.',
    honestTradeoff: {
      switchIf: [
        'You use a Windows or Linux computer alongside a Mac (or left macOS altogether).',
        'You want a free local-first app without a mandatory subscription, plus lower-cost encrypted sync.',
        'You want Kanban task boards, a capture inbox, and a visual canvas alongside daily notes.'
      ],
      stayIf: [
        'You live 100% inside Apple’s ecosystem and rely on NotePlan’s mature iPad/Apple Watch/Apple Reminders sync.',
        'You depend on NotePlan’s inline Markdown time-block syntax and plugin marketplace.',
        'You want a web app to access notes from a browser today.'
      ]
    },
    competitorPricing: {
      headline: 'From ~$7/mo (or Setapp)',
      summary:
        'Subscription required for full access (~$7–$10/mo billed annually, or via Setapp). No permanent free desktop tier.',
      bullets: [
        'Requires paid subscription after trial (~$99/yr standard)',
        'Available on macOS, iOS, iPadOS, and web — no Windows or Linux app',
        'Relies on CloudKit / iCloud Drive for default sync'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from NotePlan',
    migrationSteps: [
      {
        title: 'Pick your NotePlan folder.',
        description:
          'Open memrynote → Settings → Import → NotePlan. On macOS, the picker opens directly to your NotePlan data folder.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'NotePlan Importer',
          formatLabel: 'Native Folder',
          filename: 'NotePlan/Calendar & Notes',
          status: 'Auto-detected on macOS'
        }
      },
      {
        title: 'Daily notes & tasks map over.',
        description:
          'Daily notes become journal entries, folders and #tags carry over, and NotePlan tasks become native tasks with due dates.',
        visual: {
          kind: 'markdown-preview',
          filename: 'journal/2026-08-07.md',
          badge: 'tasks + backlinks kept',
          frontmatter: ['date: 2026-08-07', 'tags: [planning]'],
          bodyLines: [
            { before: 'Linked from ', link: '[[Q3 Roadmap]]', after: ' · 3 tasks imported' },
            { before: 'Scheduled with ', link: '[[Client Check-in]]', after: '.' }
          ]
        }
      },
      {
        title: 'Sync across every OS.',
        description:
          'Keep using the free local app, or enable zero-knowledge encrypted sync between Mac, Windows, Linux, and iPhone beta.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Independent of iCloud, so your Windows or Linux machine stays in lockstep with your Mac.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'memrynote’s built-in NotePlan importer reads both Calendar daily files and Notes folders, keeping your original NotePlan directory untouched.',
    extraFaqs: [
      {
        question: 'Does memrynote sync with Google Calendar like NotePlan?',
        answer:
          'Yes. memrynote supports two-way Google Calendar sync, CalDAV, ICS feeds, and local calendars — so your meetings sit right next to your tasks and daily journal.'
      }
    ],
    siblingKeys: ['obsidianAlternative', 'bearAlternative', 'appleNotesAlternative'],
    finalCta: {
      line1: 'Keep the daily rhythm.',
      line2: 'Run it on every OS.'
    }
  },

  googleKeepAlternative: {
    key: 'googleKeepAlternative',
    category: 'cloud-workspace',
    categoryLabel: 'Cloud workspace',
    heroSubtitle:
      'Graduate from Google’s sticky-note wall to a private, local-first workspace with Markdown notes, real task projects, calendar, and zero-knowledge encryption.',
    heroMicrocopy: 'Built-in Google Takeout importer · No Google account needed.',
    matrixSubtitle: 'A full private second brain vs color-coded Google stickies.',
    competitorPriceShort: 'Free · Google account',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Google Keep.',
    bentoCards: [
      {
        title: 'Privacy by math, not by policy.',
        description:
          'Google Keep stores every note inside your Google account with no end-to-end encryption. memrynote encrypts on your device first.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Your Computer',
          rightDevice: 'iPhone Beta',
          cipherSample: 'q5Lm9·tN2wV8·Kr4xP6·bD1c·H7yf3Z·eM0jS2·uW9nA·4pTk',
          caption: 'No Google account · XChaCha20-Poly1305',
          contrastTag: 'Zero Google access'
        }
      },
      {
        title: 'Quick capture that actually graduates.',
        description:
          'Keep’s fast capture is great until you have 400 unsorted stickies. memrynote’s Inbox catches quick ideas, voice memos, and web clips so you can file them into notes or tasks.',
        visual: {
          kind: 'capture-inbox',
          items: [
            {
              kind: 'note',
              title: 'Gift ideas for Mom',
              detail: 'Quick capture → File to Personal',
              badge: 'Quick'
            },
            {
              kind: 'voice',
              title: 'Walk idea on onboarding',
              detail: 'Transcribed locally with Whisper',
              badge: 'Voice'
            },
            {
              kind: 'clip',
              title: 'Kyoto ramen list',
              detail: 'Saved from Chrome Web Clipper',
              badge: 'Clip'
            }
          ],
          footer: 'Capture in 2 seconds — organize into a lasting vault.'
        }
      },
      {
        title: 'Plain .md files you can keep for decades.',
        description:
          'Instead of short cards trapped in a Google dashboard, every note is a full Markdown file with headings, code, tables, and [[wiki-links]].',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Second Brain',
          contrastBadge: 'Imported from Google Takeout',
          entries: [
            { name: 'Google Keep', meta: '142 notes', isFolder: true },
            { name: 'Book Notes.md', meta: '6 KB', indent: true, active: true },
            { name: 'Weekend Recipes.md', meta: '3 KB', indent: true },
            { name: 'journal', meta: 'daily log', isFolder: true },
            { name: 'projects', meta: 'tasks & boards', isFolder: true }
          ]
        }
      },
      {
        title: 'Real tasks, calendar & daily journal.',
        description:
          'Go beyond simple checklists with projects, due dates, recurring tasks, Kanban boards, and a calendar view.',
        visual: {
          kind: 'project-hub',
          projectName: 'Personal Admin',
          accentColor: '#3A9A4A',
          progressPercent: 75,
          progressLabel: '6 of 8 done',
          items: [
            { icon: 'task', label: 'Renew passport', meta: 'Mon' },
            { icon: 'note', label: 'Travel Documents', meta: 'note' },
            { icon: 'event', label: 'Dentist appointment', meta: 'Wed 9:30 AM' },
            { icon: 'file', label: 'insurance-card.pdf', meta: 'file' }
          ]
        }
      }
    ],
    preview: {
      scene: 'inbox',
      eyebrow: 'Fast capture, real organization',
      title: 'As fast as a sticky note — backed by a real knowledge base.',
      subtitle:
        'Drop links, voice memos, screenshots, and quick thoughts into your Inbox, then turn them into linked Markdown notes or scheduled tasks in one click.',
      caption: 'memrynote Inbox for quick capture, voice memos, and web clips'
    },
    detailsSubtitle: 'Moving beyond sticky notes into a private local-first workspace.',
    honestTradeoff: {
      switchIf: [
        'You want to de-Google your personal notes with genuine zero-knowledge end-to-end encryption.',
        'You have outgrown flat checklists and need real Markdown notes, wiki-links, Kanban tasks, and a calendar.',
        'You want portable .md files on disk instead of a cloud-only web widget.'
      ],
      stayIf: [
        'You mostly use Keep for shared real-time grocery lists with family on Android phones.',
        'You want a free Android app and Google Docs/Gmail sidebar widget today.',
        'You prefer ultra-minimal color-coded sticky cards over a full desktop workspace.'
      ]
    },
    competitorPricing: {
      headline: 'Free (Google account)',
      summary:
        'Free to use against your 15 GB Google account storage quota (shared with Gmail, Drive, and Photos).',
      bullets: [
        'Requires a Google account; not end-to-end encrypted',
        'No Markdown formatting, folders, or hierarchical organization',
        'No dedicated desktop app — browser/PWA only on desktop'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Google Keep',
    migrationSteps: [
      {
        title: 'Export via Google Takeout.',
        description: 'Visit takeout.google.com, select only Keep, and download your archive zip.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Google Keep Importer',
          formatLabel: 'Takeout .zip',
          filename: 'takeout-google-keep.zip',
          status: 'Built-in importer'
        }
      },
      {
        title: 'Convert stickies to Markdown.',
        description:
          'Open memrynote → Settings → Import → Google Keep. Notes, checklists, labels, and images become clean .md files.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Google Keep/Weekend Recipes.md',
          badge: 'labels + checklists kept',
          frontmatter: ['tags: [recipes, cooking]', 'created: 2025-09-02'],
          bodyLines: [
            {
              before: 'Checklists turn into clean tasks; link to ',
              link: '[[Grocery Project]]',
              after: '.'
            },
            { before: 'Images copied directly into your vault folder.' }
          ]
        }
      },
      {
        title: 'Own your vault offline.',
        description:
          'Keep everything free on your computer, or turn on XChaCha20-Poly1305 encrypted sync when you want multi-device access.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Works completely offline on macOS, Windows, and Linux with zero Google tracking.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Google Takeout exports each Keep note as JSON + HTML. memrynote’s built-in Google Keep importer parses labels, timestamps, checklists, and attachments automatically.',
    extraFaqs: [
      {
        question: 'Does memrynote have a native desktop app unlike Google Keep?',
        answer:
          'Yes. Google Keep has no native desktop app — only a browser tab. memrynote is a native desktop app for macOS, Windows, and Linux that works completely offline.'
      }
    ],
    siblingKeys: ['evernoteAlternative', 'appleNotesAlternative', 'upnoteAlternative'],
    finalCta: {
      line1: 'Outgrow sticky notes.',
      line2: 'Own a private workspace.'
    }
  },

  upnoteAlternative: {
    key: 'upnoteAlternative',
    category: 'apple-daily',
    categoryLabel: 'Apple & daily planning',
    heroSubtitle:
      'Keep the clean, fast Markdown feel — upgraded with real .md files on your disk, zero-knowledge end-to-end encryption, and built-in tasks and calendar.',
    heroMicrocopy: 'Unlimited local notes free · Real .md files · Open source.',
    matrixSubtitle: 'Open encrypted workspace vs closed-database notes app.',
    competitorPriceShort: '50-note free · ~$39.99 life',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from UpNote.',
    bentoCards: [
      {
        title: 'Live .md files, not a locked DB.',
        description:
          'UpNote hides notes inside its own database until you export. memrynote writes every note straight to disk as a plain .md file.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Personal Vault',
          contrastBadge: 'Open in VS Code or Finder anytime',
          entries: [
            { name: 'notebooks', meta: '9 folders', isFolder: true },
            { name: 'Career Notes.md', meta: '5 KB', indent: true, active: true },
            { name: 'Coffee Brewing.md', meta: '2 KB', indent: true },
            { name: 'journal', meta: 'daily log', isFolder: true },
            { name: 'attachments', meta: '34 files', isFolder: true }
          ]
        }
      },
      {
        title: 'Zero-knowledge E2EE UpNote lacks.',
        description:
          'UpNote syncs over HTTPS without end-to-end encryption — its servers can read your notes. memrynote encrypts on your device first.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook',
          rightDevice: 'Windows PC',
          cipherSample: 'e5Qr2·nK8vW3·Lx6mP1·tC9b·H4yf7D·wA0jS5·kM2nR·8pXq',
          caption: 'XChaCha20-Poly1305 · UpNote has no E2EE',
          contrastTag: 'True E2EE sync'
        }
      },
      {
        title: 'Unlimited free notes — no 50-note wall.',
        description:
          'UpNote caps free users at 50 notes. memrynote gives you unlimited local notes, tasks, journal, and inbox forever with no account.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/My Notes',
          metricValue: '∞',
          metricLabel: 'No 50-note free cap',
          crossedOut: ['50-note cap', 'Closed database', 'Server-readable sync']
        }
      },
      {
        title: 'Tasks, calendar & daily journal included.',
        description:
          'Instead of pairing UpNote with a separate task app and calendar, keep projects, Kanban boards, due dates, and daily notes in one place.',
        visual: {
          kind: 'project-hub',
          projectName: 'Side Project',
          accentColor: '#3A9A4A',
          progressPercent: 70,
          progressLabel: '7 of 10 done',
          items: [
            { icon: 'task', label: 'Ship onboarding email', meta: 'Thu' },
            { icon: 'note', label: 'Launch Copy Draft', meta: 'note' },
            { icon: 'event', label: 'User interview', meta: 'Fri 11 AM' },
            { icon: 'file', label: 'wireframes.pdf', meta: 'file' }
          ]
        }
      }
    ],
    preview: {
      scene: 'notes',
      eyebrow: 'Clean writing, open files',
      title: 'Fast, tidy Markdown writing — with full file ownership.',
      subtitle:
        'Enjoy a distraction-free editor with wiki-links, properties, callouts, and version history — backed by plain .md files you can open anywhere.',
      caption: 'memrynote Notes editor with clean layout and Markdown file storage'
    },
    detailsSubtitle: 'Why file ownership and encryption matter when picking a tidy note app.',
    honestTradeoff: {
      switchIf: [
        'You want real end-to-end encryption so synced notes are unreadable on the server.',
        'You want every note stored as an open .md file in your folder rather than inside a closed database.',
        'You want built-in tasks, Kanban, a calendar, a daily journal, and open-source code.'
      ],
      stayIf: [
        'You want a one-time ~$39.99 lifetime sync purchase with mature Android, iOS, and desktop apps right now.',
        'You prefer UpNote’s rich-text styling, custom notebook covers, and simple folder-only note-taking without tasks or calendars.'
      ]
    },
    competitorPricing: {
      headline: '50-note free · ~$1.99/mo',
      summary:
        'Free up to 50 notes; UpNote Premium is ~$1.99/mo or ~$39.99 lifetime for unlimited notes and cloud sync.',
      bullets: [
        'Free tier capped at 50 notes',
        'Sync is not end-to-end encrypted (server can read plaintext)',
        'Closed-source app with proprietary local database'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from UpNote',
    migrationSteps: [
      {
        title: 'Export notebooks as Markdown.',
        description:
          'In UpNote, open Settings → Export and choose Markdown. UpNote writes each note as a .md file mirroring your notebooks.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'UpNote Export',
          formatLabel: 'Markdown Folder',
          filename: 'upnote-markdown-export/',
          status: 'Notebooks become folders'
        }
      },
      {
        title: 'Import into your vault.',
        description:
          'Open memrynote → Settings → Import → Markdown and pick the exported folder. Notes, structure, and images come straight in.',
        visual: {
          kind: 'markdown-preview',
          filename: 'notebooks/Career Notes.md',
          badge: 'images + folders kept',
          frontmatter: ['folder: Career', 'tags: [goals]'],
          bodyLines: [
            { before: 'Link across notes using ', link: '[[2026 Review]]', after: '.' },
            { before: 'Always readable as plain text outside the app.' }
          ]
        }
      },
      {
        title: 'Keep local or add E2EE sync.',
        description:
          'Local use is free with unlimited notes forever. Add XChaCha20-Poly1305 encrypted sync when you want multi-device sync.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Encrypted on your device first — your notes never sit readable on a cloud server.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Enable “Export attachments alongside Markdown” in UpNote’s export dialog so embedded images and PDFs copy cleanly into your memrynote vault.',
    extraFaqs: [
      {
        question: 'Does memrynote have a one-time supporter plan like UpNote’s lifetime tier?',
        answer:
          'Local use is free forever with no note limit. For hosted encrypted sync, memrynote offers Plus ($4/mo yearly), Pro ($8/mo yearly), and a one-time Believer supporter plan ($500 once, 50 GB, unlimited vaults).'
      }
    ],
    siblingKeys: ['bearAlternative', 'evernoteAlternative', 'notesnookAlternative'],
    finalCta: {
      line1: 'Keep the clean writing.',
      line2: 'Add encryption & file ownership.'
    }
  }
}
