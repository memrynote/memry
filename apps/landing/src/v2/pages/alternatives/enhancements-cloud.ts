import type { AlternativeEnhancement } from './types'

export const CLOUD_ENHANCEMENTS: Record<
  'notionAlternative' | 'capacitiesAlternative' | 'evernoteAlternative' | 'onenoteAlternative',
  AlternativeEnhancement
> = {
  notionAlternative: {
    key: 'notionAlternative',
    category: 'cloud-workspace',
    categoryLabel: 'Cloud workspace',
    heroSubtitle:
      'An all-in-one workspace that opens instantaneously offline, saves every note as a plain Markdown file, and encrypts sync so nobody can read your pages.',
    heroMicrocopy: 'Built-in Notion HTML .zip importer · Free locally forever.',
    matrixSubtitle: 'Local-first encrypted Markdown vs cloud-hosted block workspace.',
    competitorPriceShort: 'Free · Plus $10/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Notion.',
    bentoCards: [
      {
        title: 'Files on disk, not cloud blocks.',
        description:
          'Notion stores your pages on its servers in a proprietary block database. memrynote writes real .md files in a folder you control.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Personal Vault',
          contrastBadge: 'Instant offline · 0 loading spinners',
          entries: [
            { name: 'projects', meta: '14 items', isFolder: true },
            { name: 'Company Wiki.md', meta: '8 KB', indent: true, active: true },
            { name: 'Launch Checklist.md', meta: '3 KB', indent: true },
            { name: 'journal', meta: '290 items', isFolder: true },
            { name: '.memry', meta: 'local SQLite', isFolder: true, muted: true }
          ]
        }
      },
      {
        title: 'True zero-knowledge encryption.',
        description:
          'Notion does not offer end-to-end encryption — staff and cloud servers can read your pages. memrynote encrypts on-device first.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Your Laptop',
          rightDevice: 'iPhone Beta',
          cipherSample: 'a7Pk3·mZ8wQ1·Vr5nL9·cT2b·F4xy0D·hJ6sE8·uW1kN·3pQv',
          caption: 'XChaCha20-Poly1305 · server never sees plaintext',
          contrastTag: 'Notion has no E2EE'
        }
      },
      {
        title: 'No account, no subscription wall.',
        description:
          'Open the app on a plane with zero Wi-Fi and zero login. Bring your own AI CLI or local Ollama model instead of paying for Notion AI.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/Workspace',
          metricValue: '0 ms',
          metricLabel: 'Offline page load',
          crossedOut: ['Cloud lag', 'Mandatory login', 'Per-seat AI upsell']
        }
      },
      {
        title: 'Notes, tasks, calendar & journal — already wired.',
        description:
          'Skip spending weekends building fragile Notion task templates. Projects, Kanban, calendar scheduling, and daily journal work out of the box.',
        visual: {
          kind: 'project-hub',
          projectName: 'Product Launch',
          accentColor: '#FF671A',
          progressPercent: 60,
          progressLabel: '6 of 10 done',
          items: [
            { icon: 'task', label: 'Finalize landing copy', meta: 'Today' },
            { icon: 'note', label: 'Launch Checklist', meta: 'note' },
            { icon: 'event', label: 'Release dry run', meta: 'Thu 4 PM' },
            { icon: 'file', label: 'press-kit.pdf', meta: 'file' }
          ]
        }
      }
    ],
    preview: {
      scene: 'home',
      eyebrow: 'Calm personal workspace',
      title: 'Everything in one dashboard — running locally on your computer.',
      subtitle:
        'Today’s tasks, calendar agenda, inbox captures, and pinned notes load instantly from disk with zero browser tabs and zero cloud latency.',
      caption: 'memrynote Home workspace with live tasks, calendar, and inbox widgets'
    },
    detailsSubtitle: 'Where memrynote beats Notion — and where Notion still wins.',
    honestTradeoff: {
      switchIf: [
        'You use Notion as a personal second brain and want real privacy (end-to-end encryption) and fast offline speed.',
        'You want to own portable .md files instead of trusting a single cloud vendor with years of writing.',
        'You are tired of rebuilding personal task trackers and daily journals from scratch with Notion databases.'
      ],
      stayIf: [
        'You run a team wiki with real-time multiplayer editing, inline comments, and granular guest permissions.',
        'Your workflow depends on complex relational databases with rollups, formulas, and public web publishing.',
        'You need a browser web app or an Android app today.'
      ]
    },
    competitorPricing: {
      headline: 'Free personal · Plus $10/mo',
      summary:
        'Free personal tier; Plus is $10/user/mo billed annually; Business is $20/user/mo (includes Notion AI).',
      bullets: [
        'Cloud-hosted only; no end-to-end encryption on any tier',
        'Notion AI bundled into Business ($20/mo) or paid add-on',
        'Exporting complex databases to clean Markdown requires cleanup'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Notion',
    migrationSteps: [
      {
        title: 'Export Notion as HTML.',
        description:
          'In Notion, choose Export → HTML with all content and subpages included. Even multi-part large zips import in one pass.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Notion Importer',
          formatLabel: 'HTML .zip',
          filename: 'notion-export-all.zip',
          status: 'Multi-part zips supported'
        }
      },
      {
        title: 'Pages, links & properties arrive.',
        description:
          'Each page becomes a Markdown file under a Notion folder; page links become [[wiki-links]] and database columns become YAML properties.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Notion/Company Wiki.md',
          badge: 'links + images copied',
          frontmatter: ['status: Active', 'owner: Personal'],
          bodyLines: [
            { before: 'See ', link: '[[Launch Checklist]]', after: ' for milestones.' },
            { before: 'Attachments saved locally in ', link: '[[assets/]]', after: '.' }
          ]
        }
      },
      {
        title: 'Work offline or turn on E2EE sync.',
        description:
          'Your Notion workspace stays untouched while you compare. Turn on encrypted sync only if you want multi-device access.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Notes stay decrypted in your local folder and encrypt with XChaCha20-Poly1305 before leaving your machine.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Important: pick Notion’s HTML export format (not Markdown & CSV) — it preserves page IDs so memrynote can accurately rewrite internal page links into [[wiki-links]] and map database properties.',
    extraFaqs: [
      {
        question: 'Does memrynote include AI without paying extra like Notion AI?',
        answer:
          'Yes. AI in memrynote is optional and connects to agent CLIs you already use (Claude Code, Codex, Antigravity) or free local models via Ollama, LM Studio, or llama.cpp — with approval-gated edits and no per-seat AI surcharge.'
      }
    ],
    siblingKeys: ['obsidianAlternative', 'capacitiesAlternative', 'anytypeAlternative'],
    finalCta: {
      line1: 'Leave the cloud lock-in.',
      line2: 'Keep your workspace.'
    }
  },

  capacitiesAlternative: {
    key: 'capacitiesAlternative',
    category: 'cloud-workspace',
    categoryLabel: 'Cloud workspace',
    heroSubtitle:
      'Own plain Markdown files offline, get real Kanban task management and calendar scheduling, and encrypt every byte before it syncs.',
    heroMicrocopy: 'Zero cloud database lock-in · Free locally forever.',
    matrixSubtitle: 'Local Markdown + built-in task system vs cloud object database.',
    competitorPriceShort: 'Free · Pro ~$9.99/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Capacities.',
    bentoCards: [
      {
        title: 'Open Markdown files, not cloud objects.',
        description:
          'Capacities stores typed objects on its servers. memrynote writes every note as a plain .md file with YAML frontmatter right on your disk.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Research Vault',
          contrastBadge: 'YAML properties on plain .md',
          entries: [
            { name: 'books', meta: '38 items', isFolder: true },
            { name: 'Four Thousand Weeks.md', meta: '5 KB', indent: true, active: true },
            { name: 'Thinking in Systems.md', meta: '7 KB', indent: true },
            { name: 'people', meta: '24 items', isFolder: true },
            { name: 'journal', meta: '180 items', isFolder: true }
          ]
        }
      },
      {
        title: 'A real task manager, not just due dates.',
        description:
          'Capacities lacks a dedicated task engine. memrynote ships projects, custom statuses, subtasks, recurring tasks, Kanban, and Calendar views.',
        visual: {
          kind: 'project-hub',
          projectName: 'Book Research',
          accentColor: '#5A4FD0',
          progressPercent: 50,
          progressLabel: '5 of 10 done',
          items: [
            { icon: 'task', label: 'Draft chapter 3 outline', meta: 'Wed' },
            { icon: 'note', label: 'Four Thousand Weeks', meta: 'note' },
            { icon: 'event', label: 'Editor call', meta: 'Thu 11 AM' },
            { icon: 'file', label: 'citations.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'End-to-end encrypted, works offline.',
        description:
          'Write on flights with full search and backlinks, and sync with XChaCha20-Poly1305 encryption that Capacities does not offer.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook',
          rightDevice: 'iPhone Beta',
          cipherSample: 'r9Xt2·vK6mN4·Qw8zP1·bH3c·L5yd7F·eA0nM9·pS2jV·6tWk',
          caption: 'Offline-first + zero-knowledge E2EE',
          contrastTag: 'Server sees ciphertext only'
        }
      },
      {
        title: 'Spatial canvas + linked daily journal.',
        description:
          'Arrange real notes, tasks, and calendar events on an infinite canvas saved as .excalidraw, beside a daily journal.',
        visual: {
          kind: 'canvas-workspace',
          boardFile: 'research-map.excalidraw',
          noteCardTitle: 'Four Thousand Weeks',
          noteCardBody: 'Key quotes + [[Time Management]] links',
          taskCardTitle: 'Writing Sprint',
          taskItems: ['Outline intro', 'Pull 3 quotes'],
          eventBadge: 'Thu · Editor call'
        }
      }
    ],
    preview: {
      scene: 'tasks',
      eyebrow: 'Notes + real task execution',
      title: 'Turn research notes into projects, tasks, and scheduled time.',
      subtitle:
        'Keep YAML frontmatter properties and wiki-links on every note, and connect them directly to projects, Kanban boards, and your calendar.',
      caption: 'memrynote Tasks workspace with projects, priorities, and linked notes'
    },
    detailsSubtitle: 'Comparing a local-first Markdown workspace with Capacities’ object studio.',
    honestTradeoff: {
      switchIf: [
        'You want full offline access and real .md files on your disk instead of a cloud-dependent object store.',
        'You need genuine end-to-end encryption so no server can read your private notes.',
        'You want native Kanban task management and recurring tasks without connecting Todoist or TickTick.'
      ],
      stayIf: [
        'Your brain clicks best with Capacities’ typed object galleries (Books, Weblinks, People, Meetings) with custom card layouts.',
        'You rely on Capacities’ WhatsApp/Telegram bot capture or mature Android and web apps.',
        'You want built-in cloud AI chat directly inside a browser.'
      ]
    },
    competitorPricing: {
      headline: 'Free · Pro ~$9.99/mo',
      summary:
        'Free core plan; Capacities Pro is ~$9.99/mo billed annually ($11.99 monthly) for AI, queries, and task integrations.',
      bullets: [
        'Cloud-stored object database without end-to-end encryption',
        'Queries, offline-sync extras, and AI sit on Pro (~$10–$12/mo)',
        'Believer tier costs ~$12.49/mo recurring (memrynote Believer is one-time)'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Capacities',
    migrationSteps: [
      {
        title: 'Export your space as Markdown.',
        description:
          'In Capacities, open Space Settings → Export and generate a Markdown archive of your objects and media.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Capacities Export',
          formatLabel: 'Markdown .zip',
          filename: 'capacities-space-export/',
          status: 'Ready for Markdown import'
        }
      },
      {
        title: 'Import folders & properties.',
        description:
          'Open memrynote → Settings → Import → Markdown. Object types become folders and properties stay in YAML frontmatter.',
        visual: {
          kind: 'markdown-preview',
          filename: 'books/Four Thousand Weeks.md',
          badge: 'YAML frontmatter kept',
          frontmatter: ['author: Oliver Burkeman', 'rating: 5'],
          bodyLines: [
            { before: 'Connected to ', link: '[[Deep Work Notes]]', after: '.' },
            { before: 'Key action: ', link: '[[Weekly Review]]', after: '.' }
          ]
        }
      },
      {
        title: 'Run free locally or add sync.',
        description:
          'Your vault works 100% offline for free. Enable XChaCha20-Poly1305 encrypted sync only when you want extra devices.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Zero-knowledge sync across macOS, Windows, Linux, and iOS beta — from $4/mo yearly.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Because Capacities exports object fields as YAML frontmatter, memrynote preserves your metadata as typed note properties you can filter and search right away.',
    extraFaqs: [
      {
        question: 'Does memrynote support custom properties like Capacities object fields?',
        answer:
          'Yes. Every memrynote note supports typed YAML frontmatter properties (text, dates, numbers, selects, checkboxes, links) stored directly in the .md file.'
      }
    ],
    siblingKeys: ['anytypeAlternative', 'notionAlternative', 'heptabaseAlternative'],
    finalCta: {
      line1: 'Keep structured notes.',
      line2: 'Own them offline.'
    }
  },

  evernoteAlternative: {
    key: 'evernoteAlternative',
    category: 'cloud-workspace',
    categoryLabel: 'Cloud workspace',
    heroSubtitle:
      'Import your .enex notebooks straight into unlimited plain Markdown files — with web clipping, local PDF/image OCR, and real end-to-end encryption.',
    heroMicrocopy: 'Built-in .enex importer · No 50-note free cap · No account needed.',
    matrixSubtitle: 'Unlimited encrypted local vault vs legacy cloud note tiers.',
    competitorPriceShort: '50-note cap · Paid tiers',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Evernote.',
    bentoCards: [
      {
        title: 'No 50-note cap. Free locally forever.',
        description:
          'Evernote caps free accounts at 50 notes, 1 notebook, and 1 device. memrynote’s local vault has zero note limits and zero nag screens.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/Archive Vault',
          metricValue: '∞',
          metricLabel: 'Unlimited notes & folders on disk',
          crossedOut: ['50-note limit', '1-notebook cap', 'Upgrade popups']
        }
      },
      {
        title: 'Web clipper & on-device PDF OCR.',
        description:
          'Keep your favorite Evernote habits: clip articles, selections, or PDFs from Chrome/Firefox, and search text inside receipts and scans locally.',
        visual: {
          kind: 'capture-inbox',
          items: [
            {
              kind: 'clip',
              title: 'Sourdough hydration guide',
              detail: 'Chrome Web Clipper → Inbox',
              badge: 'Clip'
            },
            {
              kind: 'pdf',
              title: '2026-tax-receipt.pdf',
              detail: 'On-device OCR · searchable',
              badge: 'OCR'
            },
            {
              kind: 'voice',
              title: 'Garage dimensions memo',
              detail: 'Local Whisper transcript',
              badge: 'Voice'
            }
          ],
          footer: 'OCR runs on your computer — files never upload to be indexed.'
        }
      },
      {
        title: 'End-to-end encrypted by default.',
        description:
          'Evernote can read notes on its servers. memrynote encrypts every note and attachment with XChaCha20-Poly1305 before sync.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Home Desktop',
          rightDevice: 'iPhone Beta',
          cipherSample: 'm3Kp7·zW1vN9·Qx4rL2·tC6b·G8yf0H·wS5jE3·kM9nD·1pVu',
          caption: 'Zero-knowledge sync · keys stay with you',
          contrastTag: 'Evernote has no E2EE'
        }
      },
      {
        title: 'Plain .md files, not ENML lock-in.',
        description:
          'Your 10-year archive becomes readable Markdown files and real attachment folders — plus built-in tasks, calendar, and journal.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Evernote Archive',
          contrastBadge: 'Converted from .enex → .md',
          entries: [
            { name: 'Evernote', meta: '12 notebooks', isFolder: true },
            { name: 'Home Receipts 2025.md', meta: '14 KB', indent: true, active: true },
            { name: 'Meeting Notes.md', meta: '4 KB', indent: true },
            { name: 'attachments', meta: '318 PDFs & images', isFolder: true },
            { name: 'journal', meta: 'daily entries', isFolder: true }
          ]
        }
      }
    ],
    preview: {
      scene: 'inbox',
      eyebrow: 'Clip, scan, search — locally',
      title: 'The Evernote capture workflow, rebuilt for local ownership.',
      subtitle:
        'Clip web pages, save PDFs and photos with on-device OCR search, and file everything into plain Markdown notes or tasks.',
      caption: 'memrynote Inbox handling web clips, PDFs, images, and voice memos'
    },
    detailsSubtitle: 'Bringing years of Evernote notebooks into a private local vault.',
    honestTradeoff: {
      switchIf: [
        'You hit Evernote’s 50-note free cap or rising subscription prices and want unlimited local notes you own.',
        'You want real end-to-end encryption and on-device OCR so receipts and personal docs stay private.',
        'You want Kanban projects, subtasks, and a daily journal alongside your note archive.'
      ],
      stayIf: [
        'You depend on Evernote’s Android app, web app in any browser, or email-to-Evernote forwarding.',
        'You actively share live notebooks with family or coworkers inside Evernote.',
        'You rely on searching handwritten ink inside notes.'
      ]
    },
    competitorPricing: {
      headline: '50-note free cap · Paid tiers',
      summary:
        'Free tier is capped at 50 notes, 1 notebook, and 1 device. Paid Personal/Professional plans cost significantly more per year.',
      bullets: [
        'Free tier limited to 50 notes and 1 notebook',
        'No end-to-end encryption on any tier',
        'Notes stored in proprietary ENML cloud format'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Evernote',
    migrationSteps: [
      {
        title: 'Export notebooks as .enex.',
        description:
          'In Evernote desktop, right-click each notebook and choose Export → ENEX format (.enex).',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Evernote Importer',
          formatLabel: 'Native .enex',
          filename: 'Work-Notes.enex (+ 4 files)',
          status: 'Batch import supported'
        }
      },
      {
        title: 'Import into Markdown folders.',
        description:
          'Open memrynote → Settings → Import → Evernote. Each .enex file becomes a folder with attachments, tags, checklists, and dates intact.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Evernote/Home Receipts 2025.md',
          badge: 'tags, dates & PDFs kept',
          frontmatter: ['tags: [receipts, home]', 'created: 2025-11-14'],
          bodyLines: [
            {
              before: 'Attached: ',
              link: '[[boiler-service-invoice.pdf]]',
              after: ' (OCR indexed)'
            },
            { before: 'Next checkup linked in ', link: '[[Home Maintenance]]', after: '.' }
          ]
        }
      },
      {
        title: 'Keep local or add E2EE sync.',
        description:
          'Your imported archive is free locally forever. Turn on encrypted sync from $4/mo yearly only when you want multiple devices.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Zero note caps, zero device nags, and full offline access on macOS, Windows, and Linux.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'What stays intact: notes, embedded PDFs/images, tags, checklists, and created/updated dates. Evernote internal links do not auto-convert to wiki-links, and Evernote-encrypted inline blocks are skipped.',
    extraFaqs: [
      {
        question: 'Does memrynote search inside PDFs and scanned images like Evernote?',
        answer:
          'Yes. memrynote indexes text inside PDFs, photos, and scans locally on your machine using on-device OCR — so your receipts and documents stay searchable without uploading plaintext to a cloud server.'
      }
    ],
    siblingKeys: ['onenoteAlternative', 'upnoteAlternative', 'joplinAlternative'],
    finalCta: {
      line1: 'Free your Evernote archive.',
      line2: 'Own every .md file.'
    }
  },

  onenoteAlternative: {
    key: 'onenoteAlternative',
    category: 'cloud-workspace',
    categoryLabel: 'Cloud workspace',
    heroSubtitle:
      'Move your OneNote notebooks straight into plain Markdown files on your own device — no Microsoft account, no OneDrive lock-in, and zero-knowledge sync.',
    heroMicrocopy: 'Built-in direct OneNote notebook importer · macOS, Windows & Linux.',
    matrixSubtitle: 'Private local Markdown workspace vs Microsoft OneDrive notebooks.',
    competitorPriceShort: 'Free · OneDrive storage',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from OneNote.',
    bentoCards: [
      {
        title: 'Your disk, not OneDrive.',
        description:
          'OneNote locks notebooks inside OneDrive without end-to-end encryption. memrynote writes plain .md files you can open and back up anywhere.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Work Vault',
          contrastBadge: 'No Microsoft account required',
          entries: [
            { name: 'OneNote', meta: '6 notebooks', isFolder: true },
            { name: 'Client Architecture.md', meta: '9 KB', indent: true, active: true },
            { name: 'Quarterly Specs.md', meta: '5 KB', indent: true },
            { name: 'attachments', meta: '84 images & docs', isFolder: true },
            { name: 'journal', meta: 'daily log', isFolder: true }
          ]
        }
      },
      {
        title: 'One app instead of OneNote + To Do + Outlook.',
        description:
          'Stop bouncing between three Microsoft apps. Notes, Kanban task projects, a calendar, and a daily journal live in one offline workspace.',
        visual: {
          kind: 'project-hub',
          projectName: 'Client Rollout',
          accentColor: '#2F78F0',
          progressPercent: 58,
          progressLabel: '7 of 12 done',
          items: [
            { icon: 'task', label: 'Review security questionnaire', meta: 'Today' },
            { icon: 'note', label: 'Client Architecture', meta: 'note' },
            { icon: 'event', label: 'Stakeholder demo', meta: 'Wed 3 PM' },
            { icon: 'file', label: 'deployment-plan.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Zero-knowledge encryption.',
        description:
          'Microsoft holds the keys to OneDrive notebooks. memrynote encrypts every note with XChaCha20-Poly1305 on your device before sync.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Windows PC',
          rightDevice: 'MacBook',
          cipherSample: 'n6Qr4·pM9vK2·Lw7xZ1·dB3c·J5fh8T·eW0sY4·kN2mP·8vXq',
          caption: 'No Microsoft account · server holds ciphertext only',
          contrastTag: 'OneNote has no E2EE'
        }
      },
      {
        title: 'Native on Linux too — plus canvas boards.',
        description:
          'OneNote never shipped a native Linux app. memrynote runs natively on Windows, macOS, and Linux, and includes Excalidraw canvas boards for visual sketching.',
        visual: {
          kind: 'platforms-source',
          badgeNote: 'Native Windows, macOS & Linux',
          highlightOs: 'windows-linux',
          licenseNote: 'AGPL-3.0 on GitHub'
        }
      }
    ],
    preview: {
      scene: 'canvas',
      eyebrow: 'Documents + spatial boards',
      title: 'Clean Markdown notes when you write, spatial canvas when you sketch.',
      subtitle:
        'Keep structured documents for meeting notes and specs, and use live canvas boards whenever you want freeform sketching or visual diagrams.',
      caption: 'memrynote Canvas combining live notes, tasks, images, and connectors'
    },
    detailsSubtitle: 'Moving from Microsoft OneNote to a private local-first vault.',
    honestTradeoff: {
      switchIf: [
        'You want plain Markdown files you own instead of opaque OneDrive notebook files.',
        'You need end-to-end encryption without trusting Microsoft servers with private notes.',
        'You use Linux or want tasks, a calendar, and a daily journal integrated in one calm app.'
      ],
      stayIf: [
        'You rely daily on stylus handwriting and freeform click-anywhere pages on iPad or Surface.',
        'You collaborate live in shared class or team notebooks tied into Microsoft 365 and Teams.',
        'You need Android or browser access today.'
      ]
    },
    competitorPricing: {
      headline: 'Free with Microsoft account',
      summary:
        'Free app using your OneDrive quota (5 GB free; Microsoft 365 Personal from ~$9.99/mo for 1 TB).',
      bullets: [
        'Tied to Microsoft account and OneDrive cloud storage',
        'No end-to-end encryption on synced notebooks',
        'No native Linux desktop client'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from OneNote',
    migrationSteps: [
      {
        title: 'Connect the OneNote importer.',
        description:
          'Open memrynote → Settings → Import → OneNote and sign in with Microsoft in your browser to browse your notebooks.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'OneNote Importer',
          formatLabel: 'Direct API Import',
          filename: 'Select notebooks & sections',
          status: 'Re-runnable incremental sync'
        }
      },
      {
        title: 'Notebooks become Markdown trees.',
        description:
          'Sections, subpages, tables, to-do tags, images, and attachments become organized .md files under your vault.',
        visual: {
          kind: 'markdown-preview',
          filename: 'OneNote/Client Architecture.md',
          badge: 'subpages + attachments kept',
          frontmatter: ['notebook: Work', 'created: 2026-04-18'],
          bodyLines: [
            { before: 'Subpage linked: ', link: '[[Quarterly Specs]]', after: '.' },
            { before: 'To-do tags converted to native Markdown checkboxes.' }
          ]
        }
      },
      {
        title: 'Disconnect & stay local.',
        description:
          'Use Switch Account in the importer to forget your Microsoft sign-in. Your vault runs offline forever, or syncs encrypted.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Zero Microsoft account dependency once imported. Turn on E2EE sync only if you want multi-device sync.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Running the OneNote importer a second time only pulls newly added pages. Handwriting/ink arrives as an embedded image at the bottom of the note rather than editable strokes.',
    extraFaqs: [
      {
        question: 'Does memrynote keep my Microsoft sign-in after importing OneNote?',
        answer:
          'No — Microsoft sign-in is used only during the import step, and clicking “Switch account” inside the OneNote importer clears that session completely.'
      }
    ],
    siblingKeys: ['evernoteAlternative', 'notionAlternative', 'joplinAlternative'],
    finalCta: {
      line1: 'Bring your OneNote notebooks home.',
      line2: 'Keep them as Markdown.'
    }
  }
}
