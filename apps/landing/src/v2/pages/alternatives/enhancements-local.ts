import type { AlternativeEnhancement } from './types'

export const LOCAL_ENHANCEMENTS: Record<
  'obsidianAlternative' | 'logseqAlternative' | 'anytypeAlternative',
  AlternativeEnhancement
> = {
  obsidianAlternative: {
    key: 'obsidianAlternative',
    category: 'local-markdown',
    categoryLabel: 'Local Markdown',
    heroSubtitle:
      'Keep your plain Markdown vault, wiki-links, and backlinks — without maintaining a stack of community plugins for tasks, calendar, and journal.',
    heroMicrocopy: 'Free on your device, no account. macOS, Windows, Linux & iOS beta.',
    shortAnswerOverride:
      'memrynote is a local-first alternative to Obsidian that ships notes, tasks, a calendar, and a daily journal in one app, with no plugins required. Like Obsidian, it stores every note as a plain Markdown file in a folder you own, with wiki-links and backlinks connecting your thoughts. Unlike Obsidian, task management, a calendar, and an inbox are built in rather than assembled from community plugins. memrynote runs on macOS, Windows, and Linux, is open source under AGPL-3.0, and works fully offline without an account. End-to-end encrypted sync is an optional plan from $4/mo.',
    matrixSubtitle: 'What each app does out of the box, before community plugins or add-ons.',
    competitorPriceShort: 'Free · Sync from ~$4/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Obsidian.',
    bentoCards: [
      {
        title: 'No plugin tax.',
        description:
          'Tasks, calendar, inbox and journal are first-class features — not community plugins you maintain and debug yourself.',
        visual: {
          kind: 'module-toggles',
          subtitle: 'Turn parts of the app on or off',
          initialOff: ['calendar', 'canvas'],
          footerNote: 'No calendar, no canvas, no empty space.'
        }
      },
      {
        title: 'One app, not ten.',
        description:
          'Stop stitching together Dataview, Tasks, and Calendar plugins for what should be one connected workspace.',
        visual: {
          kind: 'project-hub',
          projectName: 'Lisbon Weekend',
          accentColor: '#0EA5E9',
          progressPercent: 44,
          progressLabel: '4 of 9 done',
          items: [
            { icon: 'task', label: 'Book the sardine place', meta: 'Fri' },
            { icon: 'note', label: 'Lisbon Notes', meta: 'note' },
            { icon: 'event', label: 'Dinner with Mina', meta: 'Fri 8 PM' },
            { icon: 'file', label: 'ferry-timetable.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Encryption built in.',
        description:
          'Sync encrypts on your device. The server stores ciphertext, and only your recovery phrase holds the keys.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Your Mac',
          rightDevice: 'Work PC',
          cipherSample: 'x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz',
          caption: 'XChaCha20-Poly1305 · keys stay on your devices',
          contrastTag: 'Zero-knowledge E2EE'
        }
      },
      {
        title: 'Open and cross-platform.',
        description:
          'Open source under AGPL-3.0, on macOS, Windows and Linux, with your notes as portable Markdown you can read anywhere.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'No $50/yr commercial license needed',
          highlightOs: 'all',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      }
    ],
    preview: {
      scene: 'notes',
      eyebrow: 'Familiar files, calmer workspace',
      title: 'Your Markdown vault, upgraded with native tasks and day context.',
      subtitle:
        'Open your existing .md folder and keep editing with wiki-links, YAML frontmatter, and backlinks — while tasks, journal, and calendar work from minute one.',
      caption: 'memrynote Notes editor with wiki-links, properties, and plain .md storage'
    },
    detailsSubtitle: 'Straight answers before you move a vault from Obsidian.',
    honestTradeoff: {
      switchIf: [
        'You are tired of configuring and debugging Dataview, Tasks, and Calendar plugins after updates.',
        'You want an open-source app with commercial use included free on your device.',
        'You want native inbox capture, voice transcription, Kanban boards, and two-way calendar sync out of the box.'
      ],
      stayIf: [
        'Your workflow depends on niche Obsidian community plugins like Excalibrain, Templater scripts, or custom CSS themes.',
        'You rely on Obsidian Publish to turn your vault into a public website.',
        'You need an Android app today (memrynote iOS is in TestFlight beta; Android is planned).'
      ]
    },
    competitorPricing: {
      headline: 'Free for personal use',
      summary:
        'Free locally for personal use. Obsidian Sync starts around $4/mo; commercial use is $50/yr.',
      bullets: [
        'Core desktop app is closed-source freeware for personal use',
        'Obsidian Sync (~$4–$8/mo) and Publish (~$8/mo) are separate add-ons',
        'Commercial license is $50/user/year for teams of 2+'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Obsidian',
    migrationSteps: [
      {
        title: 'Open your vault.',
        description:
          'memrynote finds Obsidian vaults during setup and offers to work on a copy so your original stays untouched.',
        visual: {
          kind: 'vault-copy',
          heading: 'Open a copy of this Obsidian vault?',
          body: 'memrynote can copy “Lisbon” to “Lisbon-memrynote” next to it. “Lisbon” stays exactly as it is.',
          primaryAction: 'Create copy',
          secondaryAction: 'Open original'
        }
      },
      {
        title: 'Links come along.',
        description:
          'Wiki-links, backlinks, tags, and YAML frontmatter properties carry over directly as plain Markdown.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Lisbon weekend.md',
          badge: 'same file, both apps',
          frontmatter: ['status: In progress', 'project: Lisbon Weekend'],
          bodyLines: [
            { before: 'Ferry to ', link: '[[Cacilhas]]', after: ' on Saturday,' },
            { before: 'then lunch near ', link: '[[Lisbon Notes]]', after: '.' }
          ]
        }
      },
      {
        title: 'Add sync, or don’t.',
        description:
          'Everything works offline without an account. Turn on encrypted sync the day you want a second computer.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Everything works without it. Turn it on to keep the vault on your other computers, encrypted on this device first.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Why a copy: when memrynote turns a checklist line into a native task, it updates that line cleanly, so metadata tokens from Obsidian’s Tasks plugin leave the file. Working on a copy lets you test side by side without touching your Obsidian folder.',
    extraFaqs: [
      {
        question: 'Does memrynote require a commercial license for work?',
        answer:
          'No. memrynote is free for personal and commercial local use under AGPL-3.0. You only pay if you choose hosted end-to-end encrypted sync (from $4/mo yearly or $5 monthly).'
      }
    ],
    siblingKeys: ['logseqAlternative', 'noteplanAlternative', 'anytypeAlternative'],
    finalCta: {
      line1: 'Make the switch.',
      line2: 'Keep your Markdown.'
    }
  },

  logseqAlternative: {
    key: 'logseqAlternative',
    category: 'local-markdown',
    categoryLabel: 'Local Markdown',
    heroSubtitle:
      'Keep your open-source, plain Markdown graph — with flowing documents, native tasks, a calendar, and built-in zero-knowledge sync.',
    heroMicrocopy: 'Open your existing Logseq pages folder directly. Free locally.',
    matrixSubtitle: 'Document-first workspace vs block-based outliner, out of the box.',
    competitorPriceShort: 'Free · Sync ~$5/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Logseq.',
    bentoCards: [
      {
        title: 'Flowing documents, not forced bullets.',
        description:
          'Write real headings, paragraphs, code blocks, and tables — while keeping [[wiki-links]] and backlinks across your vault.',
        visual: {
          kind: 'document-vs-outliner',
          docTitle: 'Architecture Review.md',
          tags: ['#systems', '#q3'],
          paragraphs: [
            'Write long-form prose without nesting every sentence inside a bullet tree.',
            'Link directly to [[Sync Protocol]] and pull related tasks into the same project.'
          ],
          backlinks: ['2026-08-07.md', 'Release Plan.md'],
          contrastCaption: 'Document-first Markdown · no block-indent lock-in'
        }
      },
      {
        title: 'Tasks and calendar built in.',
        description:
          'Replace TODO/LATER block syntax and community plugins with real projects, Kanban boards, subtasks, and a calendar view.',
        visual: {
          kind: 'project-hub',
          projectName: 'Q3 Release',
          accentColor: '#3A9A4A',
          progressPercent: 67,
          progressLabel: '6 of 9 done',
          items: [
            { icon: 'task', label: 'Ship offline search index', meta: 'Thu' },
            { icon: 'note', label: 'Sync Protocol Notes', meta: 'note' },
            { icon: 'event', label: 'Design review', meta: 'Fri 2 PM' },
            { icon: 'file', label: 'benchmarks.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Zero-knowledge sync without Git hacks.',
        description:
          'Skip fragile iCloud conflicts or plain-text Git repos. Sync encrypts locally with XChaCha20-Poly1305 before upload.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Linux Laptop',
          rightDevice: 'Mac Studio',
          cipherSample: 'd8Lm4·qP9vR2·Kx6tW1·nJ5c·B3yz8F·mA0hQ7·pV2wE·9rTu',
          caption: 'No iCloud sync races · Yjs CRDT merge',
          contrastTag: 'Built-in E2EE sync'
        }
      },
      {
        title: 'Turn off what you don’t use.',
        description:
          'Keep a quiet writing and journal setup, or enable Inbox, Tasks, Calendar, Graph, and Canvas whenever you want them.',
        visual: {
          kind: 'module-toggles',
          subtitle: 'Native modules, zero plugin maintenance',
          initialOff: ['canvas'],
          footerNote: 'Everything is native, typed, and tested together.'
        }
      }
    ],
    preview: {
      scene: 'journal',
      eyebrow: 'Daily pages, without outliner friction',
      title: 'Daily journal pages that connect to real tasks and your calendar.',
      subtitle:
        'Keep the daily-notes habit Logseq taught you, paired with clean Markdown files and a right-hand day panel showing scheduled events and due tasks.',
      caption: 'memrynote Daily Journal with wiki-links and day schedule panel'
    },
    detailsSubtitle: 'How a document-first vault compares to Logseq’s block graph.',
    honestTradeoff: {
      switchIf: [
        'You prefer writing flowing essays, specs, and meeting notes instead of nesting everything in bullet hierarchies.',
        'You want native task projects, Kanban boards, a calendar, and an inbox without relying on plugins.',
        'You want plain .md files on disk (without migrating into Logseq’s SQLite DB graph).'
      ],
      stayIf: [
        'Your thinking relies heavily on block-level references, block embeds, and Datalog queries.',
        'You rely on Logseq’s built-in PDF annotation and flashcard spaced repetition.',
        'You need an Android app today.'
      ]
    },
    competitorPricing: {
      headline: 'Free & open source',
      summary: 'Free and open source locally. Logseq Sync is around $5/mo for encrypted sync.',
      bullets: [
        'AGPL-3.0 open-source desktop app on macOS, Windows, and Linux',
        'Free sync via iCloud, Dropbox, or Git (not end-to-end encrypted)',
        'Official Logseq Sync subscription ~$5/mo'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Logseq',
    migrationSteps: [
      {
        title: 'Locate your graph folder.',
        description:
          'In Logseq, open your graph folder on disk — your pages and journals already live as plain .md files.',
        visual: {
          kind: 'vault-copy',
          heading: 'Open your Logseq folder',
          body: 'Point memrynote at a copy of your Logseq folder. Your original graph stays untouched while you explore.',
          primaryAction: 'Create copy',
          secondaryAction: 'Open folder'
        }
      },
      {
        title: 'Wiki-links stay intact.',
        description:
          'Your [[page links]], tags, and daily journal files open cleanly as standard Markdown documents.',
        visual: {
          kind: 'markdown-preview',
          filename: 'journals/2026_08_07.md',
          badge: 'plain Markdown',
          frontmatter: ['date: 2026-08-07', 'tags: [journal, work]'],
          bodyLines: [
            { before: 'Reviewed ', link: '[[Sync Protocol]]', after: ' before the sprint.' },
            { before: 'Follow-ups tracked in ', link: '[[Q3 Release]]', after: '.' }
          ]
        }
      },
      {
        title: 'Enable sync when ready.',
        description:
          'Work locally forever for free, or turn on XChaCha20-Poly1305 encrypted sync across your machines.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'CRDT merging keeps edits clean across desktop and iOS beta without Git merge conflicts.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Logseq block properties (like id:: and collapsed::) stay readable as plain text and never cause data loss. Clean them up at your own pace.',
    extraFaqs: [
      {
        question: 'Does memrynote stay plain Markdown files instead of moving to a closed DB?',
        answer:
          'Yes. Every note and daily journal entry in memrynote is always written as a plain .md file on disk. SQLite is used only as a local index and cache that can be rebuilt from your vault.'
      }
    ],
    siblingKeys: ['obsidianAlternative', 'roamAlternative', 'tanaAlternative'],
    finalCta: {
      line1: 'Keep the local graph.',
      line2: 'Drop the bullet friction.'
    }
  },

  anytypeAlternative: {
    key: 'anytypeAlternative',
    category: 'local-markdown',
    categoryLabel: 'Local Markdown',
    heroSubtitle:
      'Same local-first, end-to-end encrypted ethos — with open plain Markdown files on disk and zero object-type setup.',
    heroMicrocopy: 'No proprietary object database. Open your notes in any editor.',
    matrixSubtitle: 'Open Markdown files + ready workspace vs proprietary object store.',
    competitorPriceShort: 'Free · Paid from ~$4/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Anytype.',
    bentoCards: [
      {
        title: 'Plain .md files, not a binary store.',
        description:
          'Anytype keeps your working notes in a proprietary protobuf database. memrynote writes readable .md files directly in your folder.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'My Vault',
          contrastBadge: 'Readable without the app',
          entries: [
            { name: 'notes', meta: '214 items', isFolder: true },
            { name: 'Product Strategy.md', meta: '6 KB', indent: true, active: true },
            { name: 'Reading List.md', meta: '3 KB', indent: true },
            { name: 'journal', meta: '365 items', isFolder: true },
            { name: '.memry', meta: 'rebuildable index', isFolder: true, muted: true }
          ]
        }
      },
      {
        title: 'Zero object-wiring required.',
        description:
          'Tasks, projects, calendar, inbox, and journal work on day one — no custom types, relations, or sets to architect first.',
        visual: {
          kind: 'project-hub',
          projectName: 'Home Renovation',
          accentColor: '#E8861C',
          progressPercent: 55,
          progressLabel: '5 of 9 done',
          items: [
            { icon: 'task', label: 'Compare tile quotes', meta: 'Mon' },
            { icon: 'note', label: 'Kitchen measurements', meta: 'note' },
            { icon: 'event', label: 'Contractor walkthrough', meta: 'Tue 10 AM' },
            { icon: 'file', label: 'floorplan-v3.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Encrypted sync that just works.',
        description:
          'Both apps encrypt before data leaves your device. memrynote uses a zero-knowledge relay so devices sync even when your laptop is asleep.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Desktop',
          rightDevice: 'iPhone Beta',
          cipherSample: 'k4Wz9·pN2vQ8·Lm7xR3·tY6b·H1cf5D·wE0jS4·nM8qK·2vXp',
          caption: 'No P2P online-at-same-time requirement',
          contrastTag: 'Always-available E2EE'
        }
      },
      {
        title: 'Open source, git-friendly, CLI-ready.',
        description:
          'Because notes are plain Markdown, you can grep them, commit them to git, pipe them through the memry CLI, or open them in VS Code.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'Includes CLI + local MCP server',
          highlightOs: 'all',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      }
    ],
    preview: {
      scene: 'tasks',
      eyebrow: 'Built-in tasks, no schema setup',
      title: 'A real task system without building custom object relations.',
      subtitle:
        'Projects, subtasks, priorities, recurring schedules, and Kanban views are first-class citizens — ready the second you open your vault.',
      caption: 'memrynote Tasks view with projects, due dates, and subtask drawer'
    },
    detailsSubtitle: 'Two local-first, encrypted apps — compared at the file layer.',
    honestTradeoff: {
      switchIf: [
        'You want every note stored as an open .md file you can read, back up, or edit in any other tool without exporting.',
        'You want tasks, a calendar, and a daily journal built in instead of wiring custom Anytype object types and sets.',
        'You prefer calm simplicity over configuring object schemas.'
      ],
      stayIf: [
        'You love modeling custom relational databases (Books, People, Recipes with custom layouts) in an object graph.',
        'You need shared spaces for real-time collaboration or an Android app today.',
        'You specifically want local peer-to-peer LAN sync with no relay server.'
      ]
    },
    competitorPricing: {
      headline: 'Free (~1 GB network)',
      summary:
        'Free local app with ~1 GB encrypted network backup; paid plans from ~$4/mo for more storage and shared spaces.',
      bullets: [
        'Local-first app is free with 1 GB P2P/backup storage',
        'Builder/Co-Creator plans add storage and shared spaces',
        'Source-available license (Any Source Available License)'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Anytype',
    migrationSteps: [
      {
        title: 'Export as Markdown.',
        description:
          'In Anytype, open Space Settings → Export and choose Markdown to unpack your objects into standard .md files.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Anytype Space',
          formatLabel: 'Markdown Export',
          filename: 'anytype-space-export/',
          status: 'Ready to import'
        }
      },
      {
        title: 'Import into your vault.',
        description:
          'Open memrynote → Settings → Import → Markdown and select your exported folder. Frontmatter and links land cleanly.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Product Strategy.md',
          badge: 'open .md file',
          frontmatter: ['type: Note', 'tags: [strategy, roadmap]'],
          bodyLines: [
            { before: 'Core principles linked to ', link: '[[Design Priorities]]', after: '.' },
            { before: 'Next milestone tracked in ', link: '[[Q4 Launch]]', after: '.' }
          ]
        }
      },
      {
        title: 'Keep local or add sync.',
        description:
          'Use your entire workspace free offline, or turn on XChaCha20-Poly1305 sync when you want multiple devices.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Your recovery phrase encrypts every note, task, and journal entry before it reaches the sync server.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Anytype custom relation widgets do not map 1:1 to Markdown, so relational sets export as separate linked .md notes — which you can organize into memrynote folders, tags, and projects.',
    extraFaqs: [
      {
        question: 'Is memrynote truly open source compared to Anytype?',
        answer:
          'Yes. memrynote is licensed under AGPL-3.0 (an OSI-approved open-source license), whereas Anytype uses a custom source-available license.'
      }
    ],
    siblingKeys: ['obsidianAlternative', 'capacitiesAlternative', 'standardNotesAlternative'],
    finalCta: {
      line1: 'Keep the encryption.',
      line2: 'Own the plain files.'
    }
  }
}
