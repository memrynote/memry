/**
 * Registry of live composite vector classes: each class's files and the builder
 * behind each file.
 *
 * Extracted from gen-protocol-vectors.ts so the runner and the registry stay
 * under the 300-line ceiling that scripts/check-line-ceilings.mjs enforces. A
 * new class is one import and one entry here.
 */
import { buildBip39Unlock } from './vectors/bip39-unlock'
import { buildCrdtCompact } from './vectors/crdt-compact'
import { buildMarkdownRoundtrip } from './vectors/markdown-roundtrip'
import { buildMarkdownSeed } from './vectors/markdown-seed'
import { buildBlockEdit } from './vectors/block-edit'
import { buildInbox } from './vectors/inbox'
import { buildNoteBlocks } from './vectors/note-blocks'
import { buildPdfHighlightAnchors } from './vectors/pdf-highlight-anchors'
import { buildPortalResolve } from './vectors/portal-resolve'
import { buildPayloadSchemas } from './vectors/payload-schemas'
import { buildRedact, buildSafeDimension } from './vectors/redact'
import { buildTelemetryEvents } from './vectors/telemetry-events'
import { buildSettingsGroups } from './vectors/settings-groups'
import { buildTagFold } from './vectors/tag-fold'
import { buildTagSchemaRefs } from './vectors/tag-schema-refs'
import { buildTaskCompletionSpawn } from './vectors/task-completion-spawn'
import { buildTaskFiltering } from './vectors/task-filtering'
import { buildTaskParsing } from './vectors/task-parsing'
import { buildTextExtract } from './vectors/text-extract'
import { buildVersionedValues } from './vectors/versioned-values'
import { buildUnlinkedMentions } from './vectors/unlinked-mentions'
import { buildWikiTargetResolution } from './vectors/wiki-target-resolution'

/** One class: its file, and the builder that produces its contents. */
export interface VectorClass {
  readonly name: string
  /** Relative to `test-vectors/`. A class may own more than one file. */
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly build: () => unknown
  }>
}

export const LIVE_CLASSES: readonly VectorClass[] = [
  { name: 'bip39-unlock', files: [{ path: 'bip39-unlock.json', build: buildBip39Unlock }] },
  { name: 'crdt-compact', files: [{ path: 'crdt-compact.json', build: buildCrdtCompact }] },
  {
    name: 'redact',
    files: [
      { path: 'redact.json', build: buildRedact },
      { path: 'safe-dimension.json', build: buildSafeDimension }
    ]
  },
  {
    name: 'telemetry-events',
    files: [{ path: 'telemetry-events.json', build: buildTelemetryEvents }]
  },
  {
    name: 'settings-groups',
    files: [{ path: 'settings-groups.json', build: buildSettingsGroups }]
  },
  {
    name: 'versioned-values',
    files: [{ path: 'versioned-values.json', build: buildVersionedValues }]
  },
  { name: 'tag-fold', files: [{ path: 'tag-fold.json', build: buildTagFold }] },
  {
    name: 'wiki-target-resolution',
    files: [{ path: 'wiki-target-resolution.json', build: buildWikiTargetResolution }]
  },
  {
    name: 'unlinked-mentions',
    files: [{ path: 'unlinked-mentions.json', build: buildUnlinkedMentions }]
  },
  {
    name: 'tag-schema-refs',
    files: [{ path: 'tag-schema-refs.json', build: buildTagSchemaRefs }]
  },
  {
    name: 'payload-schemas',
    files: [{ path: 'payload-schemas.json', build: buildPayloadSchemas }]
  },
  {
    name: 'pdf-highlight-anchors',
    files: [{ path: 'pdf-highlight-anchors.json', build: buildPdfHighlightAnchors }]
  },
  { name: 'text-extract', files: [{ path: 'text-extract.json', build: buildTextExtract }] },
  { name: 'note-blocks', files: [{ path: 'note-blocks.json', build: buildNoteBlocks }] },
  { name: 'block-edit', files: [{ path: 'block-edit.json', build: buildBlockEdit }] },
  { name: 'task-parsing', files: [{ path: 'task-parsing.json', build: buildTaskParsing }] },
  {
    name: 'task-filtering',
    files: [{ path: 'task-filtering.json', build: buildTaskFiltering }]
  },
  {
    name: 'task-completion-spawn',
    files: [{ path: 'task-completion-spawn.json', build: buildTaskCompletionSpawn }]
  },
  { name: 'markdown-seed', files: [{ path: 'markdown-seed.json', build: buildMarkdownSeed }] },
  { name: 'inbox', files: [{ path: 'inbox.json', build: buildInbox }] },
  { name: 'portal-resolve', files: [{ path: 'portal-resolve.json', build: buildPortalResolve }] },
  {
    name: 'markdown-roundtrip',
    files: [
      { path: 'markdown-roundtrip/cases.json', build: () => buildMarkdownRoundtrip().cases },
      {
        path: 'markdown-roundtrip/fuzz-families.json',
        build: () => buildMarkdownRoundtrip().fuzzFamilies
      }
    ]
  }
]
