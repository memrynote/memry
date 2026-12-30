import type { AlternativeEnhancement } from './types'

export const OUTLINER_PRIVACY_ENHANCEMENTS: Record<
  'roamAlternative' | 'tanaAlternative' | 'standardNotesAlternative' | 'notesnookAlternative',
  AlternativeEnhancement
> = {
  roamAlternative: {
    key: 'roamAlternative',
    category: 'outliner-visual',
    categoryLabel: 'Outliner & visual',
    heroSubtitle:
      'Keep [[wiki-links]], backlinks, and daily notes — without paying $15/mo from day one or locking your graph in a closed cloud database.',
    heroMicrocopy: 'Built-in Roam Research importer · Free locally forever.',
    matrixSubtitle: 'Free local Markdown vault + E2EE sync vs $15/mo cloud graph.',
    competitorPriceShort: '~$15/mo · No free tier',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Roam Research.',
    bentoCards: [
      {
        title: 'Free locally — save $165/yr.',
        description:
          'Roam requires a ~$15/mo subscription from day one. memrynote’s full desktop workspace is free forever locally, with E2EE sync from $4/mo yearly.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/Knowledge Graph',
          metricValue: '$0',
          metricLabel: 'Local vault forever (vs $165/yr)',
          crossedOut: ['$15/mo paywall', 'Cloud-only graph', 'Closed format']
        }
      },
      {
        title: 'Plain .md files, not a cloud DB.',
        description:
          'Your graph lives as standard Markdown files with [[wiki-links]] and backlinks on your own drive — readable even offline on a flight.',
        visual: {
          kind: 'document-vs-outliner',
          docTitle: 'Mental Models.md',
          tags: ['#evergreen', '#synthesis'],
          paragraphs: [
            'Write clean prose alongside structured sections instead of forcing every paragraph into indented bullets.',
            'Bidirectional links to [[Second-Order Effects]] and [[Decision Logs]] stay standard Markdown.'
          ],
          backlinks: ['2026-08-07.md', 'Strategy Memo.md'],
          contrastCaption: 'Standard [[wiki-links]] · 100% local Markdown'
        }
      },
      {
        title: 'Real tasks & calendar — not {{[[TODO]]}} hacks.',
        description:
          'Replace curly-brace TODO tags with first-class projects, due dates, recurring tasks, Kanban boards, and a real calendar view.',
        visual: {
          kind: 'project-hub',
          projectName: 'Essay Series',
          accentColor: '#5A4FD0',
          progressPercent: 50,
          progressLabel: '4 of 8 done',
          items: [
            { icon: 'task', label: 'Fact-check chapter 2', meta: 'Thu' },
            { icon: 'note', label: 'Mental Models', meta: 'note' },
            { icon: 'event', label: 'Podcast recording', meta: 'Fri 1 PM' },
            { icon: 'file', label: 'research-deck.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'End-to-end encrypted & open source.',
        description:
          'Roam hosts your graph unencrypted on its cloud servers. memrynote encrypts locally with XChaCha20-Poly1305 under an open AGPL-3.0 codebase.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook',
          rightDevice: 'Linux Laptop',
          cipherSample: 'b3Mx8·rK5vQ2·Zn9wL4·cJ1t·F7yd6H·eP0sW8·uM3kN·2qXv',
          caption: 'Zero-knowledge sync · AGPL-3.0 open source',
          contrastTag: 'Roam has no E2EE'
        }
      }
    ],
    preview: {
      scene: 'notes',
      eyebrow: 'Networked thought, local files',
      title: 'Bidirectional links and backlinks — in calm, portable Markdown.',
      subtitle:
        'Connect notes with [[wiki-links]], inspect your graph view, write daily journal pages, and keep every file locally on disk.',
      caption: 'memrynote Notes editor with wiki-links, backlinks, and local Markdown vault'
    },
    detailsSubtitle: 'Keeping networked thought without the $15/mo cloud lock-in.',
    honestTradeoff: {
      switchIf: [
        'You want to stop paying $15/mo ($165/yr) just to access your own notes offline.',
        'You want genuine end-to-end encryption and portable .md files you control.',
        'You want native task management, Kanban boards, a calendar, and a capture inbox without hacks.'
      ],
      stayIf: [
        'Your workflow depends heavily on granular block-level transclusions (`((block-ref))`) and Datalog queries.',
        'You collaborate live with others inside a shared multiplayer Roam graph.',
        'You prefer a pure bullet-outliner where every line is an addressable node.'
      ]
    },
    competitorPricing: {
      headline: '~$15/mo or ~$165/yr',
      summary:
        'Paid subscription required from day one (~$15/mo or ~$165/yr; Believer ~$500 for 5 years). No permanent free tier.',
      bullets: [
        'No ongoing free tier for personal offline use',
        'Cloud-hosted database without end-to-end encryption',
        'Closed-source proprietary web/Electron client'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Roam Research',
    migrationSteps: [
      {
        title: 'Export your Roam graph.',
        description:
          'In Roam, click the top-right menu → Export All and download your graph as Markdown or JSON.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Roam Importer',
          formatLabel: 'JSON or Markdown',
          filename: 'roam-graph-export.zip',
          status: 'Built-in Roam importer'
        }
      },
      {
        title: 'Pages & [[links]] stay connected.',
        description:
          'Open memrynote → Settings → Import → Roam. Pages, daily notes, and [[wiki-links]] convert cleanly into plain .md files.',
        visual: {
          kind: 'markdown-preview',
          filename: 'Mental Models.md',
          badge: 'backlinks preserved',
          frontmatter: ['tags: [evergreen]', 'imported: roam'],
          bodyLines: [
            { before: 'Connects directly to ', link: '[[Second-Order Effects]]', after: '.' },
            { before: 'Daily pages move cleanly into your journal folder.' }
          ]
        }
      },
      {
        title: 'Own your graph free offline.',
        description:
          'Stop paying monthly rent to open your notes. Add zero-knowledge encrypted sync from $4/mo yearly only when you need it.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Works completely offline with zero subscription — optional E2EE sync is less than a third of Roam’s cost.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Roam page-level [[links]] and daily pages carry over directly. Roam-specific `((block-id))` references are converted to readable text so nothing is lost.',
    extraFaqs: [
      {
        question: 'Does memrynote have a graph view like Roam Research?',
        answer:
          'Yes. memrynote includes an interactive local and global Graph view connecting your notes, tasks, tags, and daily journal pages — all derived from your plain Markdown files.'
      }
    ],
    siblingKeys: ['logseqAlternative', 'obsidianAlternative', 'tanaAlternative'],
    finalCta: {
      line1: 'Keep the networked graph.',
      line2: 'Drop the $15/mo lock-in.'
    }
  },

  tanaAlternative: {
    key: 'tanaAlternative',
    category: 'outliner-visual',
    categoryLabel: 'Outliner & visual',
    heroSubtitle:
      'Skip designing supertag schemas in a cloud database — get plain Markdown files, zero-knowledge encryption, local AI agents, and a ready daily workspace.',
    heroMicrocopy: 'Works 100% offline · Plain .md files · Bring your own AI agent.',
    matrixSubtitle: 'Private local Markdown + ready workspace vs cloud supertag graph.',
    competitorPriceShort: 'Free · Paid from ~$10/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Tana.',
    bentoCards: [
      {
        title: 'No supertag schema to architect first.',
        description:
          'Tana shines when you model custom #supertags, fields, and search nodes. memrynote ships tasks, projects, calendar, inbox, and journal ready to use.',
        visual: {
          kind: 'document-vs-outliner',
          docTitle: 'Product Spec.md',
          tags: ['#spec', '#active'],
          paragraphs: [
            'Start writing immediately with typed YAML properties — no mandatory node taxonomy to maintain.',
            'Link notes to [[Q3 Goals]] and track real project tasks without building custom live searches.'
          ],
          backlinks: ['2026-08-07.md', 'Sprint Planning.md'],
          contrastCaption: 'Ready out of the box · zero schema upkeep'
        }
      },
      {
        title: 'Bring your own AI — no AI credit meter.',
        description:
          'Connect Claude Code, Codex, Antigravity, or local Ollama models directly to your vault via MCP, with local Whisper voice transcription and approval-gated edits.',
        visual: {
          kind: 'capture-inbox',
          items: [
            {
              kind: 'voice',
              title: 'Founder debrief (4:12)',
              detail: 'Local Whisper transcript · zero cloud upload',
              badge: 'Whisper'
            },
            {
              kind: 'note',
              title: 'Agent diff proposal (+18, −2)',
              detail: 'Approval-gated edit on Product Spec.md',
              badge: 'MCP'
            },
            {
              kind: 'clip',
              title: 'Competitor breakdown',
              detail: 'Clipped straight into vault Inbox',
              badge: 'Clip'
            }
          ],
          footer: 'Optional AI — turn it off completely in one toggle.'
        }
      },
      {
        title: 'Truly offline & zero-knowledge encrypted.',
        description:
          'Tana runs on cloud servers without end-to-end encryption. memrynote works completely offline and encrypts sync with XChaCha20-Poly1305.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook Pro',
          rightDevice: 'Work Linux',
          cipherSample: 'y6Nq4·wL9vK1·Px3mR8·cT5b·H2fg7D·jA0sW4·uN8kE·1pXv',
          caption: 'Offline-first + XChaCha20-Poly1305 E2EE',
          contrastTag: 'Tana is cloud-only, no E2EE'
        }
      },
      {
        title: 'Files you own in a folder on disk.',
        description:
          'Every note is a portable .md file with YAML frontmatter — never locked inside a proprietary cloud graph.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Workspace Vault',
          contrastBadge: 'Portable Markdown + YAML',
          entries: [
            { name: 'specs', meta: '27 items', isFolder: true },
            { name: 'Product Spec.md', meta: '8 KB', indent: true, active: true },
            { name: 'Meeting Notes.md', meta: '3 KB', indent: true },
            { name: 'journal', meta: 'daily log', isFolder: true },
            { name: '.memry', meta: 'local index', isFolder: true, muted: true }
          ]
        }
      }
    ],
    preview: {
      scene: 'agent',
      eyebrow: 'Private AI on your own terms',
      title: 'Voice transcription and AI agents — using tools you already control.',
      subtitle:
        'Transcribe voice memos locally with Whisper, and connect your own AI CLI or local Ollama model with approval-gated diffs — or keep AI switched off.',
      caption: 'memrynote Agent proposing an approval-gated inline edit to a local Markdown note'
    },
    detailsSubtitle: 'Trading cloud supertag complexity for local speed and privacy.',
    honestTradeoff: {
      switchIf: [
        'You want offline-first speed, plain Markdown files on disk, and real end-to-end encryption.',
        'You want ready-made tasks, Kanban, calendar, and journal without maintaining custom supertag schemas.',
        'You want local Whisper voice notes and BYO/local AI instead of paying for cloud AI credits.'
      ],
      stayIf: [
        'Your workflow is built around Tana’s supertag inheritance, live search nodes, and custom AI command pipelines.',
        'You rely on Tana’s mobile voice capture app and team workspace features today.',
        'You love modeling every concept as structured outliner nodes rather than documents.'
      ]
    },
    competitorPricing: {
      headline: 'Free · Paid from ~$10/mo',
      summary:
        'Free basic tier; Tana Plus (~$10/mo) and Pro (~$18/mo) unlock AI credits, voice transcription, and advanced features.',
      bullets: [
        'Cloud-first proprietary graph with no end-to-end encryption',
        'AI voice & command features sit behind higher paid tiers',
        'Closed-source app with limited offline editing'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Tana',
    migrationSteps: [
      {
        title: 'Export nodes as Markdown.',
        description: 'In Tana, export your workspace nodes or key trees to Markdown files.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Tana Export',
          formatLabel: 'Markdown Files',
          filename: 'tana-workspace-export/',
          status: 'Ready for Markdown import'
        }
      },
      {
        title: 'Import into clean documents.',
        description:
          'Open memrynote → Settings → Import → Markdown. Notes land as readable .md files with tags and links intact.',
        visual: {
          kind: 'markdown-preview',
          filename: 'specs/Product Spec.md',
          badge: 'clean .md + YAML',
          frontmatter: ['status: In Review', 'tags: [spec, q3]'],
          bodyLines: [
            { before: 'Linked to ', link: '[[Q3 Goals]]', after: ' and ' },
            { before: 'Action items live in your native Tasks board.' }
          ]
        }
      },
      {
        title: 'Stay local or add E2EE sync.',
        description:
          'Run the full workspace and local Whisper transcription free offline, or enable encrypted sync from $4/mo yearly.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Encrypted on your device first — your thoughts and voice transcripts never train a cloud model.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Tana supertag queries do not exist in standard Markdown; organize recurring views in memrynote with native Projects, Tags, and typed YAML properties.',
    extraFaqs: [
      {
        question: 'Does memrynote transcribe voice notes like Tana Capture?',
        answer:
          'Yes — memrynote transcribes voice memos locally on your device using Whisper, directly inside your Inbox, with zero cloud upload and no AI credit limits.'
      }
    ],
    siblingKeys: ['logseqAlternative', 'capacitiesAlternative', 'roamAlternative'],
    finalCta: {
      line1: 'Skip the schema maintenance.',
      line2: 'Keep your notes private.'
    }
  },

  standardNotesAlternative: {
    key: 'standardNotesAlternative',
    category: 'privacy-encrypted',
    categoryLabel: 'Encrypted notes',
    heroSubtitle:
      'Same zero-knowledge encryption and open-source ethos — with plain Markdown files in your own folder, plus native tasks, calendar, inbox, and journal.',
    heroMicrocopy: 'XChaCha20-Poly1305 + Argon2id + Ed25519 · AGPL-3.0 open source.',
    matrixSubtitle: 'Encrypted full workspace on plain .md files vs encrypted note vault.',
    competitorPriceShort: 'Free · Paid plans $90+/yr',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Standard Notes.',
    bentoCards: [
      {
        title: 'Plain .md files on disk — no export step.',
        description:
          'Standard Notes keeps notes inside an app vault. memrynote keeps every note as a live .md file in your folder while encrypting sync end-to-end.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Private Vault',
          contrastBadge: 'Plain locally · encrypted in transit & cloud',
          entries: [
            { name: 'notes', meta: '310 items', isFolder: true },
            { name: 'Estate Checklist.md', meta: '4 KB', indent: true, active: true },
            { name: 'Medical History.md', meta: '6 KB', indent: true },
            { name: 'journal', meta: '420 items', isFolder: true },
            { name: '.memry', meta: 'local index', isFolder: true, muted: true }
          ]
        }
      },
      {
        title: 'Your whole day in one encrypted vault.',
        description:
          'Standard Notes stops at notes. memrynote puts task projects, Kanban boards, a calendar, a daily journal, and a web-clipper inbox under the same E2EE keys.',
        visual: {
          kind: 'project-hub',
          projectName: 'Tax Filing 2026',
          accentColor: '#009A42',
          progressPercent: 80,
          progressLabel: '8 of 10 done',
          items: [
            { icon: 'task', label: 'Send W-2 & receipts to CPA', meta: 'Mon' },
            { icon: 'note', label: 'Deduction Summary', meta: 'note' },
            { icon: 'event', label: 'CPA review call', meta: 'Tue 10 AM' },
            { icon: 'file', label: '2026-statement.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Auditable libsodium cryptography.',
        description:
          'memrynote encrypts with XChaCha20-Poly1305, derives keys with Argon2id, and signs updates with per-device Ed25519 keys. The code is open under AGPL-3.0.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'MacBook',
          rightDevice: 'Linux PC',
          cipherSample: 'c8Kp1·mN5vQ7·Zr2xL9·dH4b·G6yf0T·eA3sW8·kM1nP·9pXv',
          caption: 'libsodium · recovery phrase never leaves your device',
          contrastTag: 'Same zero-knowledge bar'
        }
      },
      {
        title: 'Every editor feature free on desktop.',
        description:
          'Standard Notes gates Markdown, rich editors, nested folders, and attachments behind $90+/yr tiers. In memrynote, every editor and workspace feature is free locally.',
        visual: {
          kind: 'local-vault-zero-cap',
          vaultPath: '~/Documents/Encrypted Vault',
          metricValue: '$0',
          metricLabel: 'Full Markdown, tasks & calendar free',
          crossedOut: ['Paywalled Markdown', 'Paywalled folders', '$90+/yr entry tier']
        }
      }
    ],
    preview: {
      scene: 'tasks',
      eyebrow: 'Encrypted beyond plain notes',
      title: 'Keep tasks, calendar, and daily journal under the same zero-knowledge keys.',
      subtitle:
        'Every task, project, journal entry, and attachment encrypts on your device with XChaCha20-Poly1305 — so your whole planning life stays private.',
      caption: 'memrynote Tasks view synced inside the same zero-knowledge encrypted vault'
    },
    detailsSubtitle: 'Comparing two zero-knowledge, open-source privacy tools.',
    honestTradeoff: {
      switchIf: [
        'You want plain Markdown files in your own folder, wiki-links, backlinks, and full editor features without paying $90+/yr.',
        'You want tasks, Kanban, a calendar, a daily journal, and an inbox inside the same encrypted workspace.',
        'You want a fast, modern desktop app starting at $4/mo yearly for encrypted sync (free locally).'
      ],
      stayIf: [
        'You need a browser web app, an Android app, and encrypted spreadsheets/2FA authenticator tokens today.',
        'You prefer Standard Notes’ Proton-backed ecosystem and long-standing third-party security audits.',
        'You want free multi-device encrypted sync for plain-text-only notes.'
      ]
    },
    competitorPricing: {
      headline: 'Free plain text · Paid $90+/yr',
      summary:
        'Free tier covers plain-text notes with sync; Productivity (~$90/yr) and Professional (~$120/yr) unlock Markdown editors, folders, and attachments.',
      bullets: [
        'Free tier is plain-text only (Markdown & folders require paid plans)',
        'Paid plans start around $90/yr (~$7.50/mo) billed annually',
        'Open source with mature web, iOS, Android, and desktop clients'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Standard Notes',
    migrationSteps: [
      {
        title: 'Export as decrypted Markdown.',
        description:
          'In Standard Notes, open Preferences → Backups and download a decrypted plaintext/Markdown backup.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Standard Notes Backup',
          formatLabel: 'Decrypted Text / MD',
          filename: 'standard-notes-backup/',
          status: 'Ready for Markdown import'
        }
      },
      {
        title: 'Import into your local vault.',
        description:
          'Open memrynote → Settings → Import → Markdown and pick your notes. Everything becomes plain .md files you own.',
        visual: {
          kind: 'markdown-preview',
          filename: 'notes/Estate Checklist.md',
          badge: 'plain .md on your disk',
          frontmatter: ['tags: [private, finance]', 'updated: 2026-07-19'],
          bodyLines: [
            { before: 'Link related docs like ', link: '[[Medical History]]', after: '.' },
            { before: 'Encrypts automatically when Sync is enabled.' }
          ]
        }
      },
      {
        title: 'Save your recovery phrase.',
        description:
          'Keep everything offline for free, or turn on XChaCha20-Poly1305 encrypted sync from $4/mo yearly with your own recovery phrase.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'Zero-knowledge keys derived locally via Argon2id — the server never sees your plaintext or keys.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'Choose a decrypted backup when exporting from Standard Notes so memrynote’s Markdown importer can read your files locally — delete the temporary export folder once imported.',
    extraFaqs: [
      {
        question: 'Does memrynote lock Markdown or folders behind a paid plan like Standard Notes?',
        answer:
          'No. Every editor feature — Markdown, folders, tags, wiki-links, tasks, calendar, journal, canvas, and local search — is 100% free on your device. Paid plans only add hosted zero-knowledge sync.'
      }
    ],
    siblingKeys: ['notesnookAlternative', 'joplinAlternative', 'anytypeAlternative'],
    finalCta: {
      line1: 'Keep zero-knowledge privacy.',
      line2: 'Unlock the whole workspace.'
    }
  },

  notesnookAlternative: {
    key: 'notesnookAlternative',
    category: 'privacy-encrypted',
    categoryLabel: 'Encrypted notes',
    heroSubtitle:
      'Same open-source, zero-knowledge E2EE privacy — plus real plain Markdown files on disk and native tasks, calendar, daily journal, and inbox.',
    heroMicrocopy: 'Plain .md files in your folder · XChaCha20-Poly1305 · AGPL-3.0.',
    matrixSubtitle: 'Encrypted all-in-one Markdown vault vs encrypted note app.',
    competitorPriceShort: 'Free · Paid from $1.99/mo',
    syncRowBadge: 'Paid plan',
    whySwitchLine1: 'Why switch',
    whySwitchLine2: 'from Notesnook.',
    bentoCards: [
      {
        title: 'Open .md files you can touch anytime.',
        description:
          'Notesnook stores notes inside its own encrypted app storage. memrynote writes plain .md files in your folder so VS Code, git, and terminals work natively.',
        visual: {
          kind: 'markdown-finder',
          vaultName: 'Private Vault',
          contrastBadge: 'Git-friendly · zero export friction',
          entries: [
            { name: 'notes', meta: '245 items', isFolder: true },
            { name: 'Security Audit.md', meta: '7 KB', indent: true, active: true },
            { name: 'Travel Docs.md', meta: '3 KB', indent: true },
            { name: 'journal', meta: '310 items', isFolder: true },
            { name: '.memry', meta: 'local index', isFolder: true, muted: true }
          ]
        }
      },
      {
        title: 'Tasks, calendar & journal — all encrypted.',
        description:
          'Notesnook stops at notes and notebooks. memrynote brings task projects, Kanban, a calendar, a daily journal, and an inbox into the same encrypted vault.',
        visual: {
          kind: 'project-hub',
          projectName: 'Q3 Planning',
          accentColor: '#009A42',
          progressPercent: 64,
          progressLabel: '7 of 11 done',
          items: [
            { icon: 'task', label: 'Rotate backup recovery keys', meta: 'Wed' },
            { icon: 'note', label: 'Security Audit', meta: 'note' },
            { icon: 'event', label: 'Quarterly review', meta: 'Fri 10 AM' },
            { icon: 'file', label: 'audit-report.pdf', meta: 'file' }
          ]
        }
      },
      {
        title: 'Wiki-links, backlinks & graph view.',
        description:
          'Connect ideas across notes, tasks, and daily journal pages with standard [[wiki-links]] and backlinks — not just notebook hierarchies.',
        visual: {
          kind: 'document-vs-outliner',
          docTitle: 'Security Audit.md',
          tags: ['#privacy', '#crypto'],
          paragraphs: [
            'Every note links bidirectionally to related specs like [[Sync Architecture]] and daily logs.',
            'Full-text search and PDF OCR run 100% locally on your device.'
          ],
          backlinks: ['2026-08-07.md', 'Q3 Planning.md'],
          contrastCaption: 'Networked Markdown · local-first'
        }
      },
      {
        title: 'Zero-knowledge libsodium sync.',
        description:
          'Argon2id + XChaCha20-Poly1305 + Ed25519 signatures, open source under AGPL-3.0, with zero plaintext ever reaching the server.',
        visual: {
          kind: 'cipher-sync',
          leftDevice: 'Desktop',
          rightDevice: 'iPhone Beta',
          cipherSample: 'j2Lp6·xN8vK3·Qr5mW1·cB7t·F9yf4D·eS0hA2·uM6nP·8vXq',
          caption: 'Open-source AGPL-3.0 · keys stay on your devices',
          contrastTag: 'Zero-knowledge E2EE'
        }
      }
    ],
    preview: {
      scene: 'journal',
      eyebrow: 'More than encrypted notes',
      title: 'Notes, daily journal, tasks, and calendar — one encrypted vault.',
      subtitle:
        'Keep the same zero-knowledge privacy bar you chose Notesnook for, expanded across your daily planning, capture inbox, and connected notes.',
      caption: 'memrynote Daily Journal connected to tasks, calendar, and Markdown notes'
    },
    detailsSubtitle: 'Comparing two open-source, end-to-end encrypted apps honestly.',
    honestTradeoff: {
      switchIf: [
        'You want plain .md files in a folder you control, with [[wiki-links]], backlinks, and a graph view.',
        'You want task projects, Kanban boards, a calendar, a daily journal, and local voice/PDF OCR inside one encrypted app.',
        'You want a CLI and local MCP integration for working with your notes from the terminal.'
      ],
      stayIf: [
        'You need mature Android and browser web apps alongside desktop today.',
        'You want free multi-device encrypted sync for simple notes or Notesnook’s $1.99/mo entry sync tier.',
        'You rely on Notesnook’s locked-vault individual-note PINs or Monograph encrypted public sharing.'
      ]
    },
    competitorPricing: {
      headline: 'Free · Paid from $1.99/mo',
      summary:
        'Free tier with unlimited notes and basic sync; paid Essential/Pro plans from ~$1.99–$4.99/mo add attachments, notebooks, and backups.',
      bullets: [
        'Open source (GPL-3.0) with web, Android, iOS, and desktop apps',
        'Notes live inside Notesnook’s encrypted database rather than live .md files',
        'Notes-focused — no Kanban tasks, calendar, or daily journal'
      ],
      asOf: 'Prices as of mid-2026.'
    },
    migrationHeading: 'Switch from Notesnook',
    migrationSteps: [
      {
        title: 'Export your notes as Markdown.',
        description:
          'In Notesnook, open Settings → Backup & Export and export your notes in Markdown format.',
        visual: {
          kind: 'importer-drop',
          sourceName: 'Notesnook Export',
          formatLabel: 'Markdown .zip',
          filename: 'notesnook-markdown-export.zip',
          status: 'Ready for Markdown import'
        }
      },
      {
        title: 'Import into your folder.',
        description:
          'Open memrynote → Settings → Import → Markdown and select your exported files. Notes become live .md files on disk.',
        visual: {
          kind: 'markdown-preview',
          filename: 'notes/Security Audit.md',
          badge: 'live .md files',
          frontmatter: ['tags: [privacy, audit]', 'updated: 2026-08-01'],
          bodyLines: [
            { before: 'Connect related notes with ', link: '[[Sync Architecture]]', after: '.' },
            { before: 'Edit in memrynote, VS Code, or your terminal.' }
          ]
        }
      },
      {
        title: 'Stay local or turn on E2EE sync.',
        description:
          'Everything works offline free with no account. Turn on zero-knowledge encrypted sync when you want multiple devices.',
        visual: {
          kind: 'sync-optional',
          statusLabel: 'Off',
          body: 'XChaCha20-Poly1305 encryption before upload — the server holds ciphertext and never sees your keys.',
          ctaLabel: 'Unlock Sync',
          footnote: 'From $4/mo yearly · 14-day refund'
        }
      }
    ],
    migrationNote:
      'If you used Notesnook’s “Vault” password lock on sensitive notes, unlock them before exporting to Markdown so they are included cleanly in the export.',
    extraFaqs: [
      {
        question: 'Does memrynote have a browser web app like Notesnook?',
        answer:
          'No — memrynote is a local-first native app for macOS, Windows, and Linux (with an iPhone app in TestFlight beta) so your vault always lives on your device as plain Markdown files.'
      }
    ],
    siblingKeys: ['standardNotesAlternative', 'joplinAlternative', 'anytypeAlternative'],
    finalCta: {
      line1: 'Same encrypted trust.',
      line2: 'Plain files & your whole day.'
    }
  }
}
