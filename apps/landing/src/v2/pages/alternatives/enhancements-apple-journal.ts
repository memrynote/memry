import type { AlternativeEnhancement } from './types'

export const APPLE_JOURNAL_ENHANCEMENTS: Record<
  'appleNotesAlternative' | 'bearAlternative' | 'dayOneAlternative' | 'heptabaseAlternative',
  AlternativeEnhancement
> = {
  appleNotesAlternative: {
    key: 'appleNotesAlternative',
    category: 'apple-daily',
    categoryLabel: 'Apple & daily planning',
    heroSubtitle:
      'Take your notes beyond Apple hardware — with plain Markdown files you own, real Kanban tasks, a calendar, a daily journal, and always-on E2EE sync.',
    heroMicrocopy: 'Built-in direct macOS Apple Notes importer · Mac, Windows & Linux.',
    matrixSubtitle: 'Cross-platform Markdown workspace vs Apple-only default notes.',
    competitorPriceShort: 'Free · Apple devices only',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Apple Notes.',
    bentoCards: [
      {
        title: 'Mac, Windows, and Linux.',
        description:
          'Apple Notes traps your writing on Apple devices (with a sluggish iCloud.com web fallback). memrynote runs natively on all three desktops.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'Zero Apple ecosystem lock-in',
          highlightOs: 'windows-linux',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      },
      {
        title: 'Real tasks & calendar, not flat checklists.',
        description:
          'Apple Notes stops at plain checkboxes. memrynote connects your notes to real projects, due dates, recurring tasks, Kanban boards, and a calendar.',
        visual: {
          kind: 'project-hub',
          projectName: 'Apartment Move',
          accentColor: '#FF671A',
          progressPercent: 62,
          progressLabel: '5 of 8 done',
          items: [
            { icon: 'task', label: 'Confirm movers window', meta: 'Fri' },
            { icon: 'note', label: 'Packing Room List', meta: 'note' },
            { icon: 'event', label: 'Key handover', meta: 'Sat 11 AM' },
            { icon: 'file', label: 'signed-lease.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Plain .md files, not an opaque SQLite blob.',
        description:
          'Apple Notes has no native bulk Markdown export. memrynote writes every note as a clean .md file right in your own folder from day one.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'My Vault',
          contrastBadge: 'Imported directly from Notes.app',
          entries: [
            { name: 'Apple Notes', meta: '186 notes', isFolder: true },
            { name: 'Home Renovation.md', meta: '5 KB', indent: true, active: true },
            { name: 'Book Highlights.md', meta: '4 KB', indent: true },
            { name: 'journal', meta: 'daily entries', isFolder: true },
            { name: '.memry', meta: 'local index', isFolder: true, muted: true }
          ]
        }
      },
      {
        title: 'Always-on zero-knowledge sync.',
        description:
          'Standard iCloud Notes aren’t end-to-end encrypted unless you lock individual notes or enable Advanced Data Protection. memrynote encrypts everything by default.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook Pro',
          rightDevice: 'Windows Desktop',
          cipherSample: 'w9Pk4·xM2vN7·Qr6nL1·cT8b·F3yd5H·jA0sE9·uW4kD·2pXv',
          caption: 'XChaCha20-Poly1305 · no Apple ID required',
          contrastTag: 'E2EE without iCloud'
        }
      }
    ],
    preview: {
      scene: 'home',
      eyebrow: 'Beyond simple notes',
      title: 'Notes, tasks, daily journal, and calendar — without leaving your vault.',
      subtitle:
        'Keep the calm, instant feel you like in Apple Notes, and gain real task projects, wiki-links, a calendar view, and cross-platform access.',
      caption: 'memrynote Home dashboard showing tasks, schedule, journal, and inbox'
    },
    detailsSubtitle: 'What changes when you move from Apple Notes to memrynote.',
    honestTradeoff: {
      switchIf: [
        'You also use a Windows or Linux computer and hate relying on iCloud.com.',
        'You want portable Markdown files with wiki-links, backlinks, and real version history.',
        'You want tasks, Kanban boards, a daily journal, and a calendar integrated with your notes.'
      ],
      stayIf: [
        'You live exclusively on iPhone, iPad, and Mac and love Apple Pencil quick notes and Siri dictation.',
        'You frequently share live checklists and notes with family members via iCloud.',
        'You want zero-cost iCloud sync across iPhone, iPad, and Mac with nothing else to install.'
      ]
    },
    competitorPricing: {
      headline: 'Free with Apple hardware',
      summary:
        'Included free on macOS, iOS, and iPadOS. Uses your 5 GB free iCloud quota (iCloud+ from $0.99/mo).',
      bullets: [
        'Requires Apple devices; no native Windows or Linux app',
        'No built-in bulk Markdown export',
        'No native task projects, Kanban, or daily journal'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Apple Notes',
    migrationSteps: [
      {
        title: 'Open the Apple Notes importer.',
        description:
          'In memrynote on macOS, open Settings → Import → Apple Notes and grant one-time permission to read your local Notes folders.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Apple Notes Importer',
          formatLabel: 'Direct macOS Read',
          filename: 'Choose folders to import',
          status: 'No manual export needed'
        }
      },
      {
        title: 'Folders arrive as clean .md files.',
        description:
          'Your folder tree, headings, checklists, attachments, and dates become standard Markdown notes inside your vault.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Apple Notes/Home Renovation.md',
          badge: 'folders + dates preserved',
          frontmatter: ['folder: Personal', 'created: 2025-10-08'],
          bodyLines: [
            { before: 'Connect related notes with ', link: '[[Contractor Quotes]]', after: '.' },
            { before: 'Turn any checklist item into a scheduled task.' }
          ]
        }
      },
      {
        title: 'Use free locally or sync anywhere.',
        description:
          'Your vault works offline forever for free. Enable XChaCha20-Poly1305 sync to reach Windows, Linux, and iPhone beta.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Works on Mac, Windows, and Linux with zero Apple ID or iCloud requirement.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Password-locked Apple Notes cannot be read by third-party importers while locked — unlock any note you want to bring over first, or leave it in Apple Notes.',
    extraFaqs: [
      {
        question: 'Can memrynote also import Apple Journal entries?',
        answer:
          'Yes. Alongside the Apple Notes importer, memrynote includes a dedicated Apple Journal importer in Settings → Import so your daily journal entries can join the same Markdown vault.'
      }
    ],
    siblingKeys: ['bearAlternative', 'noteplanAlternative', 'dayOneAlternative'],
    finalCta: {
      line1: 'Keep the calm feel.',
      line2: 'Take your notes everywhere.'
    }
  },

  bearAlternative: {
    key: 'bearAlternative',
    category: 'apple-daily',
    categoryLabel: 'Apple & daily planning',
    heroSubtitle:
      'A calm, typography-first Markdown app that runs on Windows, Linux, and macOS — with plain .md files on disk plus native tasks, calendar, and journal.',
    heroMicrocopy: 'Built-in Bear .bear2bk importer · Cross-platform & open source.',
    matrixSubtitle: 'Cross-platform plain Markdown workspace vs Apple-only writing app.',
    competitorPriceShort: 'Free · Pro ~$2.99/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Bear.',
    bentoCards: [
      {
        title: 'Runs on Windows and Linux too.',
        description:
          'Bear is Mac, iPhone, and iPad only. memrynote gives you the same clean writing experience on Windows, Linux, and macOS.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'No longer trapped on macOS',
          highlightOs: 'windows-linux',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      },
      {
        title: 'Real .md files, not Bear’s SQLite DB.',
        description:
          'Bear keeps working notes inside a private database until you export. memrynote writes every note as a live .md file in your folder.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Writing Vault',
          contrastBadge: 'Converted from .bear2bk → .md',
          entries: [
            { name: 'essays', meta: '31 items', isFolder: true },
            { name: 'Slow Software.md', meta: '6 KB', indent: true, active: true },
            { name: 'Design Notes.md', meta: '4 KB', indent: true },
            { name: 'journal', meta: '240 items', isFolder: true },
            { name: 'attachments', meta: '48 images', isFolder: true }
          ]
        }
      },
      {
        title: 'Tasks, calendar & journal built in.',
        description:
          'Bear focuses purely on writing. memrynote adds a daily journal with day context, full task projects, and a calendar right next to your notes.',
        visual: {
          kind: 'journal-day-context',
          dateLabel: 'Wednesday, Aug 6',
          filename: 'journal/2026-08-06.md',
          entrySnippet:
            'Finished the second draft of [[Slow Software]]. Clean prose feels better when tasks aren’t in a separate app.',
          tasks: [
            { label: 'Edit closing section', done: true },
            { label: 'Publish essay on Friday' }
          ],
          eventLabel: '4:00 PM · Coffee with Sam'
        }
      },
      {
        title: 'End-to-end encrypted sync, no iCloud.',
        description:
          'Bear Pro syncs through CloudKit inside Apple’s walls. memrynote encrypts locally with XChaCha20-Poly1305 and syncs across any OS.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook Air',
          rightDevice: 'Linux Desktop',
          cipherSample: 'p8Lx3·wK5vN1·Zm7rQ4·cH2b·D9fg6T·jY0sW8·uN4kP·1mXv',
          caption: 'Zero-knowledge E2EE · independent of iCloud',
          contrastTag: 'Cross-OS encrypted sync'
        }
      }
    ],
    preview: {
      scene: 'notes',
      eyebrow: 'Calm typography, full power',
      title: 'A quiet Markdown editor — connected to the rest of your day.',
      subtitle:
        'Write distraction-free with nested #tags, [[wiki-links]], cover photos, and callouts — backed by real files on your disk.',
      caption: 'memrynote Notes editor with tags, wiki-links, cover image, and clean typography'
    },
    detailsSubtitle: 'Comparing Bear’s Apple writing craft with a cross-platform vault.',
    honestTradeoff: {
      switchIf: [
        'You need your notes on a Windows or Linux computer in addition to your Mac.',
        'You want live .md files in a folder you control instead of an app-managed database.',
        'You want real task management, a calendar, a daily journal, and local AI in the same app.'
      ],
      stayIf: [
        'You want a pure, ultra-lightweight Apple-native writing app with mature iPad/Apple Watch/Pencil apps.',
        'You love Bear’s custom typography themes and $2.99/mo iCloud sync pricing and never use Windows or Linux.',
        'You rely on Bear’s nested inline #tag/subtag sidebar as your sole organizational model.'
      ]
    },
    competitorPricing: {
      headline: 'Free · Bear Pro ~$2.99/mo',
      summary:
        'Free local Apple app; Bear Pro (~$2.99/mo or ~$29.99/yr) adds iCloud sync, themes, and extra export formats.',
      bullets: [
        'Apple-only (macOS, iOS, iPadOS) — no Windows or Linux',
        'Working notes live inside Bear’s database, not open .md files',
        'Notes-only — no task projects, Kanban, or calendar'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Bear',
    migrationSteps: [
      {
        title: 'Export a .bear2bk backup.',
        description:
          'In Bear, open File → Backup Notes to save a single .bear2bk archive containing all your notes and images.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Bear Importer',
          formatLabel: 'Native .bear2bk',
          filename: 'Bear-Notes-2026-08.bear2bk',
          status: 'Preserves tags & images'
        }
      },
      {
        title: 'Import straight to Markdown.',
        description:
          'Open memrynote → Settings → Import → Bear and pick your .bear2bk file. Notes, #tags, links, and attachments land as plain .md files.',
        visual: {
          kind: 'markdown-preview',
          filename: 'essays/Slow Software.md',
          badge: '#tags & attachments kept',
          frontmatter: ['tags: [writing, essays]', 'created: 2026-02-11'],
          bodyLines: [
            { before: 'Internal links stay connected: ', link: '[[Design Notes]]', after: '.' },
            { before: 'Every image is stored right next to your vault.' }
          ]
        }
      },
      {
        title: 'Keep local or sync cross-OS.',
        description:
          'Use the full app free on your computer, or turn on XChaCha20-Poly1305 sync across Mac, Windows, Linux, and iPhone beta.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Encrypted before upload so your sync works on every OS without iCloud.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Exporting as .bear2bk (Bear’s native backup format) keeps nested tags, embedded images, and creation dates far more cleanly than plain Markdown export.',
    extraFaqs: [
      {
        question: 'Does memrynote preserve Bear’s #tags and wiki-links?',
        answer:
          'Yes. The built-in Bear importer reads .bear2bk backups and brings over your #tags, internal note links, attachments, and timestamps into standard Markdown files.'
      }
    ],
    siblingKeys: ['appleNotesAlternative', 'upnoteAlternative', 'noteplanAlternative'],
    finalCta: {
      line1: 'Keep the writing craft.',
      line2: 'Break free of Apple-only.'
    }
  },

  dayOneAlternative: {
    key: 'dayOneAlternative',
    category: 'apple-daily',
    categoryLabel: 'Apple & daily planning',
    heroSubtitle:
      'Write one end-to-end encrypted Markdown file per day on macOS, Windows, and Linux — right beside your tasks, calendar, and notes, with no subscription lock-in.',
    heroMicrocopy: 'One plain .md file per day · Free locally forever · Open source.',
    matrixSubtitle: 'Open Markdown daily journal + workspace vs mobile-first diary app.',
    competitorPriceShort: 'Free Basic · Paid plans',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Day One.',
    bentoCards: [
      {
        title: 'Your day right beside the page.',
        description:
          'Day One is an isolated diary. memrynote’s journal shows the tasks you finished, your calendar events, and notes you touched that day.',
        visual: {
          kind: 'journal-day-context',
          dateLabel: 'Friday, Aug 7',
          filename: 'journal/2026-08-07.md',
          entrySnippet:
            'Long walk along the river after shipping the release. Good reminder to keep Fridays unscheduled.',
          tasks: [
            { label: 'Ship v1.4 release notes', done: true },
            { label: 'Call Mom before dinner', done: true }
          ],
          eventLabel: '7:30 PM · Dinner with Mina'
        }
      },
      {
        title: 'One .md file per day — readable in 2056.',
        description:
          'Your memories shouldn’t live inside a proprietary subscription app. Every entry is a plain YYYY-MM-DD.md file you can read anywhere forever.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Life Journal',
          contrastBadge: 'Plain-text longevity',
          entries: [
            { name: 'journal', meta: '1,042 days', isFolder: true },
            { name: '2026-08-07.md', meta: '3 KB', indent: true, active: true },
            { name: '2026-08-06.md', meta: '2 KB', indent: true },
            { name: '2026-08-05.md', meta: '4 KB', indent: true },
            { name: 'attachments', meta: 'photos & voice', isFolder: true }
          ]
        }
      },
      {
        title: 'Native on Windows, Linux, and macOS.',
        description:
          'Day One has no native Windows or Linux desktop app — only a web view. memrynote runs natively and offline on every desktop.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'Native Windows & Linux journaling',
          highlightOs: 'windows-linux',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      },
      {
        title: 'Zero-knowledge encrypted, open source.',
        description:
          'Entries encrypt on your device with XChaCha20-Poly1305 before sync — and unlike Day One, the full source is public under AGPL-3.0 to verify.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Desktop',
          rightDevice: 'iPhone Beta',
          cipherSample: 'h4Kp9·zW2vL6·Mx8rN1·qB3c·G7yf5D·wS0jE4·kT9nA·6pVu',
          caption: 'Auditable AGPL-3.0 encryption · keys never leave you',
          contrastTag: 'Open-source E2EE'
        }
      }
    ],
    preview: {
      scene: 'journal',
      eyebrow: 'Daily reflection with context',
      title: 'A private daily journal that remembers what actually happened.',
      subtitle:
        'Use weekday templates, revisit past entries with On This Day, track habits, and see your tasks and schedule beside every entry.',
      caption: 'memrynote Daily Journal with day panel, calendar heatmap, and habit metrics'
    },
    detailsSubtitle: 'Building a private journal that outlives any single company.',
    honestTradeoff: {
      switchIf: [
        'You want every journal entry stored as a portable plain-text .md file you own unconditionally.',
        'You journal on Windows or Linux and want a real offline desktop app instead of a browser tab.',
        'You want your daily reflection connected to your tasks, calendar, and reference notes in one encrypted vault.'
      ],
      stayIf: [
        'You rely on Day One’s automatic GPS location/weather stamping, Instagram imports, or printed physical book orders.',
        'You journal primarily on Android (memrynote iOS is in TestFlight beta; Android is planned).',
        'You want multiple separate photo-heavy travel diaries with map views.'
      ]
    },
    competitorPricing: {
      headline: 'Free Basic · Paid plans',
      summary:
        'Free single-device Basic plan; paid plans (Silver/Gold, ~$35–$50/yr) unlock multi-device sync, unlimited photos, and audio.',
      bullets: [
        'Multi-device sync and unlimited media sit behind paid subscription',
        'Closed-source proprietary database (Automattic)',
        'No native Windows or Linux desktop app'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Day One',
    migrationSteps: [
      {
        title: 'Export your Day One journal.',
        description:
          'In Day One, open Export and save your journal as Plain Text / Markdown (or JSON) with media included.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Day One Export',
          formatLabel: 'Text / Markdown',
          filename: 'dayone-journal-export/',
          status: 'Ready for Markdown import'
        }
      },
      {
        title: 'Import into daily .md files.',
        description:
          'Open memrynote → Settings → Import → Markdown and select your exported files. Entries stay readable in any editor forever.',
        visual: {
          kind: 'markdown-preview',
          filename: 'journal/2026-08-07.md',
          badge: '1 file per day',
          frontmatter: ['date: 2026-08-07', 'mood: calm'],
          bodyLines: [
            { before: 'Linked memory: ', link: '[[Lisbon Notes]]', after: '.' },
            { before: 'Weekday template & On This Day work automatically.' }
          ]
        }
      },
      {
        title: 'Journal free offline, or sync E2EE.',
        description:
          'Write offline forever at $0 on your computer, or turn on zero-knowledge encrypted sync across your devices.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Your most private writing encrypts on-device with XChaCha20-Poly1305 before reaching the cloud.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Tip: if you also keep entries in Apple Journal on iPhone, memrynote ships a dedicated Apple Journal importer right inside Settings → Import.',
    extraFaqs: [
      {
        question: 'Does memrynote have On This Day and journal templates like Day One?',
        answer:
          'Yes. memrynote supports weekday-specific journal templates, prompts, calendar heatmaps, and revisiting past entries alongside your tasks and schedule for that date.'
      }
    ],
    siblingKeys: ['appleNotesAlternative', 'standardNotesAlternative', 'notesnookAlternative'],
    finalCta: {
      line1: 'Write a journal that lasts decades.',
      line2: 'One Markdown file per day.'
    }
  },

  heptabaseAlternative: {
    key: 'heptabaseAlternative',
    category: 'outliner-visual',
    categoryLabel: 'Outliner & visual',
    heroSubtitle:
      'Pair a spatial canvas of live cards with plain Markdown files, end-to-end encryption, and a full daily workspace for tasks, calendar, and journal.',
    heroMicrocopy: 'Live Canvas (.excalidraw) + plain .md notes · Free locally forever.',
    matrixSubtitle: 'Open Markdown + live canvas + daily workflow vs cloud whiteboards.',
    competitorPriceShort: 'From ~$8.99/mo · No free tier',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Heptabase.',
    bentoCards: [
      {
        title: 'Spatial canvas backed by real files.',
        description:
          'Arrange live notes, tasks, events, and PDFs on an infinite whiteboard saved as a plain .excalidraw file right inside your vault.',
        visual: {
          kind: 'canvas-workspace',
          boardFile: 'thesis-board.excalidraw',
          noteCardTitle: 'Distributed Consensus',
          noteCardBody: 'Raft vs Paxos · linked to [[CRDT Notes]]',
          taskCardTitle: 'Paper Milestones',
          taskItems: ['Finish Section 3', 'Verify citations'],
          eventBadge: 'Thu · Advisor review'
        }
      },
      {
        title: 'Plain .md files, not cloud cards.',
        description:
          'Heptabase stores cards in its own cloud format. memrynote writes every card as a portable .md file you can open in any editor.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Research Vault',
          contrastBadge: '.md notes + .excalidraw boards',
          entries: [
            { name: 'research', meta: '94 cards', isFolder: true },
            { name: 'Distributed Consensus.md', meta: '7 KB', indent: true, active: true },
            { name: 'CRDT Notes.md', meta: '5 KB', indent: true },
            { name: 'canvases', meta: '6 .excalidraw boards', isFolder: true },
            { name: 'journal', meta: 'research log', isFolder: true }
          ]
        }
      },
      {
        title: 'Free locally — no mandatory $9/mo.',
        description:
          'Heptabase has no ongoing free plan. memrynote’s entire desktop app is free on your device forever, with optional E2EE sync from $4/mo yearly.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/Research',
          metricValue: '$0',
          metricLabel: 'Free local vault + canvas forever',
          crossedOut: ['Mandatory subscription', 'Cloud card lock-in', 'Unencrypted cloud']
        }
      },
      {
        title: 'End-to-end encrypted + full daily workspace.',
        description:
          'Add real task projects, Kanban, a calendar, a daily journal, and XChaCha20-Poly1305 encrypted sync that Heptabase does not offer.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook Pro',
          rightDevice: 'Desktop Linux',
          cipherSample: 'f2Km7·pN4wQ9·Vr8xL3·dH1c·B6yf0T·eA5sW2·uN9kM·3pXv',
          caption: 'Zero-knowledge sync · open source AGPL-3.0',
          contrastTag: 'Heptabase has no E2EE'
        }
      }
    ],
    preview: {
      scene: 'canvas',
      eyebrow: 'Live cards on an infinite board',
      title: 'Think spatially on a canvas — backed by real notes and tasks.',
      subtitle:
        'Drop live note cards, tasks, calendar events, and images onto a board, sketch connections with freehand ink, and edit anything in place.',
      caption: 'memrynote Canvas whiteboard with live note cards, tasks, and connectors'
    },
    detailsSubtitle: 'Comparing visual research boards with a local-first all-in-one vault.',
    honestTradeoff: {
      switchIf: [
        'You want plain Markdown files on disk and real end-to-end encryption instead of a proprietary cloud format.',
        'You want a free local app (or $4/mo E2EE sync) rather than a mandatory ~$8.99/mo subscription.',
        'You want spatial boards connected directly to a full task manager, calendar, inbox, and daily journal.'
      ],
      stayIf: [
        'Your core workflow is deep academic PDF annotation with side-by-side multi-level nested whiteboards.',
        'You rely on Heptabase’s mature Readwise/PDF highlight card pipeline and Android mobile app.',
        'Whiteboard-first visual research matters more to you than daily task/calendar management.'
      ]
    },
    competitorPricing: {
      headline: 'From ~$8.99/mo (yearly)',
      summary:
        'Paid subscription required after trial (~$8.99/mo billed annually or ~$11.99/mo monthly). No permanent free tier.',
      bullets: [
        'No free tier beyond the initial trial window',
        'Cloud sync is not end-to-end encrypted',
        'Closed-source proprietary card storage format'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Heptabase',
    migrationSteps: [
      {
        title: 'Export cards as Markdown.',
        description:
          'In Heptabase, export your whiteboards or card library to Markdown from the export menu.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Heptabase Export',
          formatLabel: 'Markdown Cards',
          filename: 'heptabase-cards-md/',
          status: 'Ready for Markdown import'
        }
      },
      {
        title: 'Import into your local vault.',
        description:
          'Open memrynote → Settings → Import → Markdown. Every card becomes a linked .md file you can drop onto live Canvas boards.',
        visual: {
          kind: 'markdown-preview',
          filename: 'research/Distributed Consensus.md',
          badge: 'usable on Canvas + Notes',
          frontmatter: ['tags: [distributed, papers]', 'board: thesis-board'],
          bodyLines: [
            { before: 'Linked card: ', link: '[[CRDT Notes]]', after: '.' },
            { before: 'Place live on any .excalidraw canvas without duplicating text.' }
          ]
        }
      },
      {
        title: 'Work offline or enable sync.',
        description:
          'Keep your research vault free offline forever, or enable XChaCha20-Poly1305 encrypted sync across computers.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Both your Markdown notes and .excalidraw boards stay in your folder and sync end-to-end encrypted.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Heptabase whiteboard spatial coordinates do not export into standard Markdown, so cards import as linked .md notes that you can arrange onto live memrynote Canvas boards.',
    extraFaqs: [
      {
        question: 'Are memrynote Canvas cards copies or live links to my Markdown notes?',
        answer:
          'Live links. When you edit a note card on a memrynote Canvas board, you are editing the real .md file in your vault — and tasks or events on the board stay live too.'
      }
    ],
    siblingKeys: ['capacitiesAlternative', 'obsidianAlternative', 'roamAlternative'],
    finalCta: {
      line1: 'Think visually on a canvas.',
      line2: 'Own every Markdown card.'
    }
  }
}
