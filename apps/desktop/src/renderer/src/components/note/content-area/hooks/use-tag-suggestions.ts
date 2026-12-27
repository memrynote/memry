/* oxlint-disable typescript/no-explicit-any */

import { foldTag } from '@memry/shared/tag-fold'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { createHashTagInlinePlugin, HASH_TAG_INLINE_PLUGIN_KEY } from '../hash-tag-inline-plugin'
import { expandToTextblocks, getTransactionChangedRange, isFullDocRange } from '../pm-changed-range'
import { hasEditorPlugin, registerEditorPlugin } from '../register-editor-plugin'
import { defaultTagColorName } from '@/components/note/tags-row/tag-colors'
import { useSidebarNavigation } from '@/hooks/use-sidebar-navigation'

interface TagSuggestionsParams {
  editor: any
  editorContainerRef: React.RefObject<HTMLDivElement | null>
  tagColorMap?: Map<string, string>
  tagIconMap?: Map<string, string>
  onTagClick?: (tag: string, pill: HTMLElement) => boolean
}

interface TagSuggestionsResult {
  getTagColor: (tag: string) => string
  handleTagSuggestionSelect: (tag: string, color: string, nodePos: number) => void
}

export function useTagSuggestions({
  editor,
  editorContainerRef,
  tagColorMap,
  tagIconMap,
  onTagClick
}: TagSuggestionsParams): TagSuggestionsResult {
  const { openSidebarItem } = useSidebarNavigation()
  const onTagClickRef = useRef(onTagClick)
  useEffect(() => {
    onTagClickRef.current = onTagClick
  }, [onTagClick])
  const tagColorMapRef = useRef(tagColorMap)
  const tagIconMapRef = useRef(tagIconMap)

  // Keep refs in sync
  useEffect(() => {
    tagColorMapRef.current = tagColorMap
    tagIconMapRef.current = tagIconMap
  }, [tagColorMap, tagIconMap])

  const getTagColor = useCallback((tag: string): string => {
    // Fall back to a deterministic palette color derived from the tag name
    // (instead of a flat grey) when the tag has no explicit color yet.
    // Maps are keyed by lowercase; tag identity is case-insensitive.
    return tagColorMapRef.current?.get(foldTag(tag)) || defaultTagColorName(tag)
  }, [])

  // Register hashTag inline plugin on editor's tiptap instance (skipped when
  // already registered at editor construction via `createNoteEditorExtensions`).
  useEffect(() => {
    if (hasEditorPlugin(editor, HASH_TAG_INLINE_PLUGIN_KEY)) return undefined
    const plugin = createHashTagInlinePlugin(getTagColor)
    return registerEditorPlugin(editor, plugin)
  }, [editor, getTagColor])

  // Re-color + re-icon existing hashTag nodes from the current tag maps. Runs
  // when the maps change and on every doc change: a tag rename rewrites the
  // open note's chips after the maps already moved on, so the chip arrives
  // with the old tag's stored color/icon (#3051).
  useLayoutEffect(() => {
    const tiptap = editor._tiptapEditor
    if (!tiptap) return undefined

    const reconcile = (from?: number, to?: number): void => {
      const colorMap = tagColorMapRef.current
      if (!colorMap || colorMap.size === 0) return
      const iconMap = tagIconMapRef.current

      const { state } = tiptap
      let tr = state.tr
      let changed = false

      const visit = (node: any, pos: number): boolean | undefined => {
        if (node.type.name === 'hashTag') {
          if (from !== undefined && to !== undefined && (pos < from || pos + node.nodeSize > to)) {
            return false
          }
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ProseMirror node attrs are untyped; the node's schema defines this attr
          const tagKey = foldTag(node.attrs.tag as string)
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ProseMirror node attrs are untyped; the node's schema defines this attr
          const correctColor = colorMap.get(tagKey) || defaultTagColorName(node.attrs.tag as string)
          const correctIcon = iconMap?.get(tagKey) ?? ''
          if (node.attrs.color !== correctColor || (node.attrs.icon ?? '') !== correctIcon) {
            tr = tr.setNodeMarkup(pos, undefined, {
              ...node.attrs,
              color: correctColor,
              icon: correctIcon
            })
            changed = true
          }
          return false
        }
        return undefined
      }

      if (from !== undefined && to !== undefined && typeof state.doc.nodesBetween === 'function') {
        state.doc.nodesBetween(from, to, visit)
      } else {
        state.doc.descendants(visit)
      }

      if (changed) {
        tiptap.view.dispatch(tr)
      }
    }

    tagColorMapRef.current = tagColorMap
    tagIconMapRef.current = tagIconMap
    reconcile()
    const onUpdate = ({
      transaction,
      appendedTransactions
    }: {
      transaction: any
      appendedTransactions?: any[]
    }): void => {
      const appendedDocChanged = Boolean(appendedTransactions?.some((tr) => tr?.docChanged))
      if (!transaction?.docChanged && !appendedDocChanged) return
      const oldDoc = transaction?.docs?.[0]
      const doc = tiptap.state?.doc
      if (
        !transaction?.docChanged ||
        appendedDocChanged ||
        !oldDoc ||
        !doc ||
        transaction.doc !== doc ||
        typeof doc.nodesBetween !== 'function'
      ) {
        reconcile()
        return
      }
      const changed = getTransactionChangedRange(transaction, oldDoc)
      if (!changed || isFullDocRange(changed, doc)) {
        reconcile()
        return
      }
      const bounds = expandToTextblocks(doc, changed.newFrom, changed.newTo)
      reconcile(bounds.from, bounds.to)
    }
    tiptap.on('update', onUpdate)
    return () => {
      tiptap.off('update', onUpdate)
    }
  }, [editor, tagColorMap, tagIconMap])

  // Tag pill click handler — navigates to tag drill-down
  useEffect(() => {
    const container = editorContainerRef.current
    if (!container) return undefined

    const handleTagClick = (e: MouseEvent) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event targets are typed EventTarget; this handler is bound to elements, so the target is the Element/Node
      const pill = (e.target as HTMLElement).closest<HTMLElement>('.inline-hash-tag')
      if (!pill) return

      const tag = pill.dataset.hashTag
      const color = pill.dataset.hashTagColor || ''
      if (tag && onTagClickRef.current?.(tag, pill)) return
      if (tag) {
        openSidebarItem({
          type: 'tag',
          title: tag,
          path: '/tags/' + tag,
          entityId: tag,
          color
        })
      }
    }

    container.addEventListener('click', handleTagClick)
    return () => container.removeEventListener('click', handleTagClick)
  }, [openSidebarItem, editorContainerRef])

  const handleTagSuggestionSelect = useCallback(
    (tag: string, color: string, nodePos: number) => {
      const tiptap = editor._tiptapEditor
      if (!tiptap) return

      const hashTagNodeType = tiptap.state.schema.nodes.hashTag
      if (!hashTagNodeType) return

      const oldNode = tiptap.state.doc.nodeAt(nodePos)
      if (oldNode?.type.name !== 'hashTag') return

      const icon = tagIconMapRef.current?.get(foldTag(tag)) ?? ''
      const newNode = hashTagNodeType.create({ tag, color, icon })
      const tr = tiptap.state.tr.replaceWith(nodePos, nodePos + oldNode.nodeSize, newNode)
      tiptap.view.dispatch(tr)
    },
    [editor]
  )

  return { getTagColor, handleTagSuggestionSelect }
}
