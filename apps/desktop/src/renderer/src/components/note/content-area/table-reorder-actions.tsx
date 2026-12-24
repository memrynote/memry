import type { FC } from 'react'
import { useBlockNoteEditor, useComponentsContext } from '@blocknote/react'
import { useT } from '@memry/i18n/renderer'

import { getLiveProseMirrorView } from './live-prosemirror-view'
import { adjacentTableReorderTarget, reorderTableLine, tableReorderSource } from './table-reorder'

export const TableReorderActions: FC<{ cell: HTMLTableCellElement }> = ({ cell }) => {
  const editor = useBlockNoteEditor()
  const components = useComponentsContext()
  const { t } = useT('notes')
  const view = getLiveProseMirrorView(editor)
  if (!view || !components) return null

  const row = tableReorderSource(view, cell, 'row', editor)
  const column = tableReorderSource(view, cell, 'column', editor)
  if (!row || !column) return null

  const inlineEnd = getComputedStyle(cell).direction === 'rtl' ? -1 : 1
  const actions = [
    { source: row, direction: -1, label: t('editor.table.reorder.rowUp') },
    { source: row, direction: 1, label: t('editor.table.reorder.rowDown') },
    {
      source: column,
      direction: inlineEnd === 1 ? -1 : 1,
      label: t('editor.table.reorder.columnLeft')
    },
    { source: column, direction: inlineEnd, label: t('editor.table.reorder.columnRight') }
  ] as const
  const available = actions.flatMap(({ source, direction, label }) => {
    const to = adjacentTableReorderTarget(view, source, direction)
    return to === null ? [] : [{ source, label, to }]
  })
  if (available.length === 0) return null

  const { Divider, Item } = components.Generic.Menu
  return (
    <>
      <Divider />
      {available.map(({ source, to, label }) => (
        <Item key={`${source.axis}-${to}`} onClick={() => reorderTableLine(view, source, to)}>
          {label}
        </Item>
      ))}
    </>
  )
}
