export type AlternativeKey =
  | 'obsidianAlternative'
  | 'notionAlternative'
  | 'noteplanAlternative'
  | 'capacitiesAlternative'
  | 'evernoteAlternative'
  | 'logseqAlternative'
  | 'anytypeAlternative'
  | 'appleNotesAlternative'
  | 'bearAlternative'
  | 'roamAlternative'
  | 'onenoteAlternative'
  | 'upnoteAlternative'
  | 'joplinAlternative'
  | 'googleKeepAlternative'
  | 'tanaAlternative'
  | 'heptabaseAlternative'
  | 'standardNotesAlternative'
  | 'notesnookAlternative'
  | 'dayOneAlternative'

export type CompareCategory =
  | 'all'
  | 'local-markdown'
  | 'cloud-workspace'
  | 'privacy-encrypted'
  | 'apple-daily'
  | 'outliner-visual'

export type PreviewSceneId =
  | 'notes'
  | 'inbox'
  | 'tasks'
  | 'journal'
  | 'calendar'
  | 'home'
  | 'canvas'
  | 'agent'

export type BentoVisualSpec =
  | {
      readonly kind: 'module-toggles'
      readonly subtitle: string
      readonly initialOff?: readonly string[]
      readonly footerNote: string
    }
  | {
      readonly kind: 'project-hub'
      readonly projectName: string
      readonly accentColor: string
      readonly progressPercent: number
      readonly progressLabel: string
      readonly items: readonly {
        readonly icon: 'task' | 'note' | 'event' | 'file'
        readonly label: string
        readonly meta: string
      }[]
    }
  | {
      readonly kind: 'cipher-sync'
      readonly leftDevice: string
      readonly rightDevice: string
      readonly cipherSample: string
      readonly caption: string
      readonly contrastTag: string
    }
  | {
      readonly kind: 'platforms-source'
      readonly badgeNote: string
      readonly highlightOs?: 'windows-linux' | 'all'
      readonly licenseNote: string
    }
  | {
      readonly kind: 'markdown-finder'
      readonly vaultName: string
      readonly contrastBadge: string
      readonly entries: readonly {
        readonly name: string
        readonly meta: string
        readonly isFolder?: boolean
        readonly indent?: boolean
        readonly active?: boolean
        readonly muted?: boolean
      }[]
    }
  | {
      readonly kind: 'journal-day-context'
      readonly dateLabel: string
      readonly filename: string
      readonly entrySnippet: string
      readonly tasks: readonly { readonly label: string; readonly done?: boolean }[]
      readonly eventLabel: string
    }
  | {
      readonly kind: 'canvas-workspace'
      readonly boardFile: string
      readonly noteCardTitle: string
      readonly noteCardBody: string
      readonly taskCardTitle: string
      readonly taskItems: readonly string[]
      readonly eventBadge: string
    }
  | {
      readonly kind: 'document-vs-outliner'
      readonly docTitle: string
      readonly tags: readonly string[]
      readonly paragraphs: readonly string[]
      readonly backlinks: readonly string[]
      readonly contrastCaption: string
    }
  | {
      readonly kind: 'capture-inbox'
      readonly items: readonly {
        readonly kind: 'clip' | 'pdf' | 'voice' | 'note'
        readonly title: string
        readonly detail: string
        readonly badge: string
      }[]
      readonly footer: string
    }
  | {
      readonly kind: 'local-vault-zero-cap'
      readonly vaultPath: string
      readonly metricValue: string
      readonly metricLabel: string
      readonly crossedOut: readonly string[]
    }

export interface BentoCardSpec {
  readonly title: string
  readonly description: string
  readonly visual: BentoVisualSpec
}

export type MigrationStepVisual =
  | {
      readonly kind: 'vault-copy'
      readonly heading: string
      readonly body: string
      readonly primaryAction: string
      readonly secondaryAction: string
    }
  | {
      readonly kind: 'importer-drop'
      readonly sourceName: string
      readonly formatLabel: string
      readonly filename: string
      readonly status: string
    }
  | {
      readonly kind: 'markdown-preview'
      readonly filename: string
      readonly badge: string
      readonly frontmatter: readonly string[]
      readonly bodyLines: readonly {
        readonly before: string
        readonly link?: string
        readonly after?: string
      }[]
    }
  | {
      readonly kind: 'sync-optional'
      readonly statusLabel: string
      readonly body: string
      readonly ctaLabel: string
      readonly footnote: string
    }

export interface MigrationStepSpec {
  readonly title: string
  readonly description: string
  readonly visual: MigrationStepVisual
}

export interface AlternativeEnhancement {
  readonly key: AlternativeKey
  readonly category: Exclude<CompareCategory, 'all'>
  readonly categoryLabel: string
  readonly heroSubtitle: string
  readonly heroMicrocopy: string
  readonly shortAnswerOverride?: string
  readonly matrixSubtitle: string
  readonly competitorPriceShort: string
  readonly syncRowBadge?: string
  readonly whySwitchLine1: string
  readonly whySwitchLine2: string
  readonly bentoCards: readonly [BentoCardSpec, BentoCardSpec, BentoCardSpec, BentoCardSpec]
  readonly preview: {
    readonly scene: PreviewSceneId
    readonly eyebrow: string
    readonly title: string
    readonly subtitle: string
    readonly caption: string
  }
  readonly detailsSubtitle: string
  readonly honestTradeoff: {
    readonly switchIf: readonly string[]
    readonly stayIf: readonly string[]
  }
  readonly competitorPricing: {
    readonly headline: string
    readonly summary: string
    readonly bullets: readonly string[]
    readonly asOf: string
  }
  readonly migrationHeading: string
  readonly migrationSteps: readonly [MigrationStepSpec, MigrationStepSpec, MigrationStepSpec]
  readonly migrationNote: string
  readonly extraFaqs: readonly { readonly question: string; readonly answer: string }[]
  readonly siblingKeys: readonly [AlternativeKey, AlternativeKey, AlternativeKey]
  readonly finalCta: {
    readonly line1: string
    readonly line2: string
    readonly footnote?: string
  }
}
