import type { ZodType } from 'zod'

import {
  AgentConversationSyncPayloadSchema,
  AgentMessageSyncPayloadSchema,
  CanvasFolderSyncPayloadSchema,
  HomePageSyncPayloadSchema,
  PdfHighlightSyncPayloadSchema,
  StickyDraftSyncPayloadSchema,
  VaultLockSyncPayloadSchema
} from '../../src/sync-payloads'

export interface PayloadTypeSpec {
  type: string
  schema: ZodType
  valid: Record<string, unknown>
  boundary: Record<string, unknown>
  /** The key a newer client wrote that this schema does not model. */
  unknownKey: string
  unknownValue: unknown
  /** A record type only desktop writes: not in the iOS declaration (§13.1). */
  desktopOnly?: boolean
}

const CLOCK = { 'device-a': 1 }

export const EXTRA_SPECS: PayloadTypeSpec[] = [
  {
    type: 'pdf_highlight',
    schema: PdfHighlightSyncPayloadSchema,
    valid: {
      kind: 'text',
      color: 'yellow',
      sourceKind: 'file_note',
      sourceId: 'note-pdf-1',
      ownerNoteId: null,
      sourceHash: 'sha256:abcdef0123456789',
      sourceFilename: 'Light at the forest edge.pdf',
      page: 8,
      quote: 'Survival peaked at the gap edge, not at the center.',
      prefix: 'after the dry season. ',
      suffix: ' The strongest response occurred',
      rects: [{ x: 0.12, y: 0.34, width: 0.65, height: 0.03 }],
      anchorState: 'anchored',
      comment: 'Compare soil moisture before choosing the next planting site.',
      commentUpdatedAt: '2026-04-16T00:00:00.000Z',
      deletedAt: null,
      clock: CLOCK,
      fieldClocks: { color: CLOCK, comment: CLOCK },
      createdAt: '2026-04-16T00:00:00.000Z',
      modifiedAt: '2026-04-16T00:00:00.000Z'
    },
    boundary: {
      kind: 'area',
      color: 'blue',
      sourceKind: 'attachment',
      sourceId: 'att-1',
      ownerNoteId: 'note-1',
      sourceHash: null,
      sourceFilename: '',
      page: 1,
      quote: null,
      prefix: null,
      suffix: null,
      rects: [],
      anchorState: 'unplaced',
      comment: null,
      commentUpdatedAt: null,
      deletedAt: null,
      clock: {},
      fieldClocks: {}
    },
    unknownKey: 'reviewNote',
    unknownValue: 'checked against revised edition'
  },
  {
    // Read-only locks, desktop only. Desktop's seed of a pre-sync lock pushes
    // its whole `vault_locks` row, so `id` and `syncedAt` ride along unmodelled.
    type: 'vault_lock',
    schema: VaultLockSyncPayloadSchema,
    valid: {
      targetKind: 'folder',
      target: 'Projects',
      locked: true,
      clock: CLOCK,
      createdAt: '2026-04-16T00:00:00.000Z',
      updatedAt: '2026-04-16T00:00:00.000Z'
    },
    boundary: { targetKind: '', target: '', locked: false, clock: {} },
    unknownKey: 'syncedAt',
    unknownValue: '2026-04-16T00:00:01.000Z',
    desktopOnly: true
  },
  {
    // Canvas folders, desktop only. The id is derived from the path
    // (`canvasFolderSyncId`); a soft delete states `deletedAt`.
    type: 'canvas_folder',
    schema: CanvasFolderSyncPayloadSchema,
    valid: {
      id: 'cvf_work/q3',
      vaultId: 'vault-1',
      path: 'Work/Q3',
      icon: 'folder',
      clock: CLOCK,
      deletedAt: null
    },
    boundary: { path: '', icon: null, deletedAt: null, clock: {} },
    unknownKey: 'color',
    unknownValue: '#aabbcc',
    desktopOnly: true
  },
  {
    // Home boards, desktop only. `widgets` is opaque JSON array text; desktop
    // pushes its whole `home_pages` row, so `id` and `syncedAt` ride along.
    type: 'home_page',
    schema: HomePageSyncPayloadSchema,
    valid: {
      name: 'Home',
      icon: 'house',
      position: 1,
      widgets: '[{"id":"w1","type":"inbox"}]',
      cover: { ref: 'unsplash:abc', focus: 40 },
      clock: CLOCK,
      createdAt: '2026-04-16T00:00:00.000Z',
      updatedAt: '2026-04-16T00:00:00.000Z'
    },
    boundary: { name: '', icon: null, position: 0, widgets: '[]', cover: null, clock: {} },
    unknownKey: 'syncedAt',
    unknownValue: '2026-04-16T00:00:01.000Z',
    desktopOnly: true
  },
  {
    // Unsent sticky text, desktop only. Desktop pushes its whole
    // `sticky_drafts` row, so `id` and `syncedAt` ride along unmodelled.
    type: 'sticky_draft',
    schema: StickyDraftSyncPayloadSchema,
    valid: {
      content: 'buy milk',
      kind: 'task',
      clock: CLOCK,
      createdAt: '2026-04-16T00:00:00.000Z',
      modifiedAt: '2026-04-16T00:00:00.000Z'
    },
    boundary: { content: '', kind: '', clock: {} },
    unknownKey: 'syncedAt',
    unknownValue: '2026-04-16T00:00:01.000Z',
    desktopOnly: true
  },
  {
    // Agent conversations, desktop only. The wire carries the title plain; a
    // client seals it at rest (chapter 04 §4.17), never on the wire.
    type: 'agent_conversation',
    schema: AgentConversationSyncPayloadSchema,
    valid: {
      vaultId: 'vault-1',
      title: 'Plan the week',
      backend: 'local',
      backendModel: 'llama3',
      trustList: ['read_note'],
      pinned: true,
      clock: CLOCK,
      fieldClocks: { title: CLOCK, pinned: CLOCK },
      createdAt: 1760000000000,
      updatedAt: 1760000000001,
      deletedAt: null
    },
    boundary: {
      vaultId: '',
      title: '',
      backend: '',
      backendModel: null,
      trustList: [],
      pinned: false,
      fieldClocks: {},
      createdAt: 0,
      updatedAt: 0
    },
    unknownKey: 'archivedAt',
    unknownValue: 1760000000002,
    desktopOnly: true
  },
  {
    // Agent messages, desktop only: terminal statuses only, written once.
    // `content` and `attachments` are plain on the wire and sealed at rest.
    type: 'agent_message',
    schema: AgentMessageSyncPayloadSchema,
    valid: {
      conversationId: 'conv-1',
      role: 'user',
      content: { role: 'user', data: { text: 'What is due today?' } },
      attachments: [
        {
          kind: 'note',
          refId: 'abc123def456',
          label: 'Plan',
          snapshotAt: 1760000000000,
          snapshot: {
            mode: 'inline_note',
            title: 'Plan',
            contentMarkdown: '# Plan',
            truncated: false
          }
        }
      ],
      toolCallId: null,
      status: 'completed',
      clock: CLOCK,
      createdAt: 1760000000000,
      updatedAt: 1760000000000,
      deletedAt: null
    },
    boundary: {
      conversationId: '',
      role: 'user',
      content: { role: 'user', data: { text: '' } },
      attachments: [],
      toolCallId: null,
      status: 'error',
      createdAt: 0,
      updatedAt: 0
    },
    unknownKey: 'tokenCount',
    unknownValue: 42,
    desktopOnly: true
  }
]
