import { useMemo } from 'react'
import { DEFAULT_COLUMNS, type ColumnConfig } from '@memry/contracts/folder-view-api'
import { useContainerWidth } from '@/hooks/use-container-width'

const defaults = new Map(DEFAULT_COLUMNS.map((column) => [column.id, column.width]))
defaults.set('created', 130)
defaults.set('wordCount', 80)
defaults.set('kind', 100)
const weights = new Map([
  ['title', 3],
  ['folder', 1],
  ['tags', 2]
])

export function useTableLayout(columns: ColumnConfig[], leadingWidth: number) {
  const [tableWidth, measureTable] = useContainerWidth()
  const layout = useMemo(() => {
    const sizes = columns.map(({ id, width }) => {
      const base = defaults.get(id) ?? 150
      const size = width ?? base
      return { size, weight: size === base ? (weights.get(id) ?? 0) : 0 }
    })
    const totalColumnsWidth = sizes.reduce((sum, col) => sum + col.size, 0)
    const extra = tableWidth - leadingWidth - totalColumnsWidth
    // Leave room for the timestamp before sharing the remaining space.
    const last = columns.at(-1)
    const reserve = last?.id === 'modified' ? Math.max(0, 180 - (last.width ?? 130)) : 0
    const totalWeight = sizes.reduce((sum, col) => sum + col.weight, 0)
    const unit = totalWeight ? Math.max(0, extra - reserve) / totalWeight : 0
    const widths = sizes.map(({ size, weight }) => size + Math.floor(unit * weight))
    return { totalColumnsWidth, widths }
  }, [columns, leadingWidth, tableWidth])

  return { ...layout, measureTable }
}
