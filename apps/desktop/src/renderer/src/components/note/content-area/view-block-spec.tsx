import { lazy, Suspense } from 'react'
import { insertOrUpdateBlockForSlashMenu } from '@blocknote/core'
import { createReactBlockSpec } from '@blocknote/react'
import { memryCodeBlockOptions } from '@memry/editor-schema/code-block'
import {
  VIEW_BLOCK_LANGUAGE,
  serializeViewBlockDefinition,
  type ViewBlockDefinition
} from '@memry/shared/view-block'
import { toast } from 'sonner'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import type { EditorSchema } from './editor-schema'
import { createUntitledViewFolder } from './new-view-folder'

const log = createLogger('ViewBlock')

/** What `/view` starts from: the notes touched most recently, a list of ten. */
export const STARTER_VIEW_DEFINITION: ViewBlockDefinition = {
  source: { kind: 'vault' },
  layout: 'list',
  order: [{ property: 'modified', direction: 'desc' }],
  limit: 10
}

/** What `/chart` starts from: the journal, with the property still to pick. */
export const STARTER_CHART_DEFINITION: ViewBlockDefinition = {
  source: { kind: 'journal' },
  layout: 'chart',
  chart: {}
}

/** Blocks this window just inserted with `/view`; they open with the source menu up. */
export const freshViewBlocks = new Set<string>()

/** Blocks this window just inserted with `/chart`; they open with the chart settings up. */
export const freshChartBlocks = new Set<string>()

/** Blocks inserted with `/new view`: invalidate the sidebar folder cache on mount. */
export const freshViewFolders = new Set<string>()

// Lazy-loaded so FolderTableView, FolderGalleryView, FolderListView, FilterBuilder,
// ChartSettings, and folder-row-navigation stay out of NotePage's cold startup bundle.
const LazyViewBlockContent = lazy(async () => ({
  default: (await import('./view-block')).ViewBlockContent
}))

/**
 * The spec whose render `codeBlockViews` routes `memry-view` code blocks to
 * (`editor-schema.ts` takes `.implementation.render` from it).
 *
 * Keeps `<pre hidden><code ref={contentRef} /></pre>` mounted synchronously so
 * ProseMirror never loses its `contentDOM` while the heavy table/chart renderer
 * chunk loads on demand.
 */
export const createViewBlockSpec = createReactBlockSpec(
  {
    type: 'codeBlock' as const,
    propSchema: {
      language: { default: memryCodeBlockOptions.defaultLanguage ?? 'text' }
    },
    content: 'plain' as const
  },
  {
    render: (props) => {
      if (props.block.props.language !== VIEW_BLOCK_LANGUAGE) {
        return (
          <pre>
            <code ref={props.contentRef} />
          </pre>
        )
      }
      return (
        <div className="memry-view-block my-1 w-full" data-memry-view="">
          <Suspense fallback={null}>
            <LazyViewBlockContent block={props.block} editor={props.editor} />
          </Suspense>
          <pre hidden>
            <code ref={props.contentRef} />
          </pre>
        </div>
      )
    }
  }
)

/**
 * Insert a view block for `definition` and move the caret past it. Left
 * inside, the next keystroke would land in the definition's JSON rather than
 * in the note.
 */
function insertViewBlock(
  editor: EditorSchema['BlockNoteEditor'],
  definition: ViewBlockDefinition,
  fresh: Set<string>
): void {
  const inserted = insertOrUpdateBlockForSlashMenu(editor, {
    type: 'codeBlock',
    props: { language: VIEW_BLOCK_LANGUAGE },
    content: serializeViewBlockDefinition({ ...definition })
  })
  fresh.add(inserted.id)
  const next = editor.getNextBlock(inserted.id)
  const nextIsEmptyParagraph =
    next?.type === 'paragraph' && Array.isArray(next.content) && next.content.length === 0
  const target =
    next && nextIsEmptyParagraph
      ? next
      : editor.insertBlocks([{ type: 'paragraph' }], inserted.id, 'after')[0]
  editor.setTextCursorPosition(target, 'start')
}

export function getViewSlashMenuItem(
  editor: EditorSchema['BlockNoteEditor'],
  labels: { title: string; group: string; subtext: string }
) {
  return {
    title: labels.title,
    onItemClick: () => insertViewBlock(editor, STARTER_VIEW_DEFINITION, freshViewBlocks),
    aliases: ['view', 'query', 'base', 'database', 'saved view', 'embed view'],
    group: labels.group,
    subtext: labels.subtext
  }
}

export function getNewViewSlashMenuItem(
  editor: EditorSchema['BlockNoteEditor'],
  labels: { title: string; group: string; subtext: string; failed: string },
  getNotePath: () => Promise<string | undefined>
) {
  const insert = async (): Promise<void> => {
    try {
      const path = await createUntitledViewFolder(await getNotePath(), labels.failed)
      insertViewBlock(
        editor,
        {
          source: { kind: 'folder', path },
          layout: 'list',
          order: [{ property: 'modified', direction: 'desc' }]
        },
        freshViewFolders
      )
    } catch (err) {
      log.error('Failed to create the folder for a new view', err)
      toast.error(extractErrorMessage(err, labels.failed))
    }
  }
  return {
    title: labels.title,
    onItemClick: () => void insert(),
    aliases: ['new view', 'new database', 'inline database', 'collection', 'new folder view'],
    group: labels.group,
    subtext: labels.subtext
  }
}

export function getChartSlashMenuItem(
  editor: EditorSchema['BlockNoteEditor'],
  labels: { title: string; group: string; subtext: string }
) {
  return {
    title: labels.title,
    onItemClick: () => insertViewBlock(editor, STARTER_CHART_DEFINITION, freshChartBlocks),
    aliases: ['chart', 'graph', 'plot', 'heatmap', 'tracker', 'habit', 'trend'],
    group: labels.group,
    subtext: labels.subtext
  }
}
