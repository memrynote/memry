import { nodeToBlock, type Block, type BlockNoteEditor } from '@blocknote/core'
import { writeHtmlCommentTokens } from '@memry/editor-schema/inline'
import { normalizeSerializedMarkdown } from '@memry/shared/empty-lines'
import { extractInlineColorRuns, restoreInlineColorTokens } from '@memry/shared/inline-colors'
import type { Node as PMNode } from '@tiptap/pm/model'

import { schemaBlocks } from './block-casts'

export type TableMarkdownWriter = Pick<BlockNoteEditor, 'blocksToMarkdownLossy'>
type Table = Extract<Block, { type: 'table' }>
type HeaderCell = Extract<Table['content']['rows'][number]['cells'][number], { type: 'tableCell' }>

const serializable = new WeakMap<PMNode, Map<number, boolean>>()

export function canMakeTableHeader(
  writer: TableMarkdownWriter,
  container: PMNode,
  doc: PMNode,
  index: number
): boolean {
  let results = serializable.get(container)
  const cached = results?.get(index)
  if (cached !== undefined) return cached

  const block: Block = nodeToBlock(container, doc)
  if (block.type !== 'table') return false
  const row = block.content.rows[index]
  if (!row) return false

  // Test the serialized header, not visible text: an inline atom or a marked
  // space can write non-whitespace Markdown. Spans don't affect that test.
  const header: Table = {
    ...block,
    children: [],
    content: {
      type: 'tableContent',
      headerRows: 1,
      columnWidths: [],
      rows: [
        {
          cells: row.cells.map((cell): HeaderCell => ({
            type: 'tableCell',
            content: Array.isArray(cell) ? cell : cell.content,
            props: {
              backgroundColor: 'default',
              textColor: 'default',
              textAlignment: 'left',
              colspan: 1,
              rowspan: 1
            }
          }))
        }
      ]
    }
  }
  const { blocks, replacements } = extractInlineColorRuns([header])
  const markdown = writeHtmlCommentTokens(blocks, (value) =>
    writer.blocksToMarkdownLossy(schemaBlocks(value))
  )
  const line = restoreInlineColorTokens(normalizeSerializedMarkdown(markdown), replacements).split(
    '\n',
    1
  )[0]
  const survives = line.replaceAll('|', '').trim() !== ''
  if (!results) {
    results = new Map()
    serializable.set(container, results)
  }
  results.set(index, survives)
  return survives
}
