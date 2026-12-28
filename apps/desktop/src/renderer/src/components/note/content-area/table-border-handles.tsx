import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FC,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { TableHandlesExtension } from '@blocknote/core/extensions'
import {
  ColorPickerButton,
  ComponentsContext,
  SplitButton,
  TableCellMenu,
  TableHandleMenu,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorChange,
  useEditorSelectionChange,
  useExtension
} from '@blocknote/react'
import { ShadCNDefaultComponents } from '@blocknote/shadcn'
import { useT } from '@memry/i18n/renderer'

import type { EditorState } from '@tiptap/pm/state'
import { getLiveProseMirrorView } from './live-prosemirror-view'
import {
  BAR_THICKNESS,
  CELL_SELECTOR,
  findTableCellPos,
  measure,
  measureFocus,
  sameFocusRing,
  type FocusRing,
  type Geometry
} from './table-handle-geometry'
import { isTableMenuShortcut } from './table-keyboard-menu'
import { TableLineActions } from './table-line-actions'
import { hasLogicalTableOrder } from './table-reorder'
import { TableReorderActions } from './table-reorder-actions'
import { useTableReorderGesture } from './use-table-reorder-gesture'

/**
 * Table row/column/cell handles that sit ON the table's own border lines.
 *
 * BlockNote's stock handles (`tableHandles`, disabled where this renders) are
 * floating-ui elements anchored `placement: 'left'` / `'top'` against a row or
 * column, so they always float NEXT TO the table rather than on it. No amount
 * of restyling moves them onto a border line — hence our own overlay, measured
 * from the DOM.
 *
 * Mount point: one overlay per hovered table, portalled into that table's
 * `.tableWrapper`. The wrapper is `position: relative` and is also the
 * horizontal scroll container (`@blocknote/core/dist/style.css`), so bars
 * placed in its content coordinates scroll with the table for free and clip
 * with it. prosemirror-tables' table view keeps its content DOM inside a
 * `.tableWrapper-inner` child and its `ignoreMutation` returns true for
 * anything outside that child, so appending to the wrapper is invisible to
 * ProseMirror.
 *
 * Which bars appear, only while the pointer is over a table — all three are
 * placed from the ONE hovered cell:
 *   - the TABLE's inline-start outer border, centred on that cell's row
 *     (vertical)  -> `TableHandleMenu orientation="row"`
 *   - the TABLE's block-start outer border, centred over that cell's column
 *     (horizontal) -> `TableHandleMenu orientation="column"`
 *   - that cell's own inline-end border (vertical)
 *                 -> `TableCellMenu` (Colors, split/merge)
 *
 * Row and column live on the table's OUTER edges on purpose. An interior
 * vertical line belongs to two cells at once — the line to a cell's left is
 * also the line to its neighbour's right — so a handle there would silently
 * address either of them. An outer edge is shared with nothing, and the one
 * interior line we do use, the cell's inline-end border, is claimed by the
 * cell menu, which is the only menu that needs a single cell.
 *
 * Each is a short nub centred on its border segment, not a bar spanning the
 * whole line: a full-length bar reads as a thickened table border rather than
 * a control, and lighting up every cell of the hovered row at once was the
 * noise this replaced.
 *
 * The menus are BlockNote's own, not copies: rebuilding them would mean
 * rebuilding the nine-swatch colour picker with them, so the nubs are only a
 * new trigger for menus that already exist.
 *
 * Separately from all of this, and driven by the caret rather than the pointer,
 * the cell holding the selection is ringed in the user's accent — see
 * `measureFocus`, and gets the row and column actions on a keyboard shortcut —
 * see `openKeyboardMenu`. Hover is not a gesture every user has: without that
 * shortcut, adding a row or deleting a column is unreachable by keyboard and by
 * touch alike.
 */

/**
 * How wide the resize shield is, centred on the focused cell's inline-end
 * border. Wide enough to cover prosemirror-tables' own grab zone around that
 * line, narrow enough that clicking into the next cell still works.
 */
const RESIZE_SHIELD_WIDTH = 7

/**
 * Keeps a pointer event off the editor root.
 *
 * prosemirror-tables installs column resizing through `handleDOMEvents`
 * (`{ mousedown: handleMouseDown }` in `prosemirror-tables/dist/index.js`), and
 * ProseMirror binds those on `view.dom`. So an element INSIDE the editor that
 * stops propagation is enough — the resize handler never sees the event. That
 * is the whole reason this is a DOM shield rather than a plugin: registering a
 * plugin on a live editor destroys the Yjs undo manager, and resizing decides
 * from pointer coordinates rather than from a handle element, so hiding
 * `.column-resize-handle` in CSS would change only the cursor, not the drag.
 */
const stopEvent = (event: { stopPropagation: () => void }): void => event.stopPropagation()

/** Marks the overlay so pointer bookkeeping can tell it apart from the table. */
const OVERLAY_ATTR = 'data-memry-table-handles'

/**
 * Marks the resize shield, for the same pointer bookkeeping.
 *
 * The shield covers the focused cell's inline-end border, which is the exact
 * strip that cell's own nub stands on. It is not a `<td>`, so without this the
 * hover lookup reads a pointer that reached it as "the table was left".
 */
const SHIELD_ATTR = 'data-memry-table-resize-shield'

/** Marks a menu that was moved out of the wrapper, for its layer in base.css. */
const MENU_CLASS = 'memry-table-menu'

const { DropdownMenu: HandleMenuRoot, DropdownMenuTrigger: HandleMenuTrigger } =
  ShadCNDefaultComponents.DropdownMenu

/** The popup `Generic.Menu.Dropdown` renders, for the keyboard menu's `finalFocus`. */
const KeyboardMenuPopup = ShadCNDefaultComponents.DropdownMenu.DropdownMenuContent

/** The pin for the keyboard's menu, which belongs to no bar. */
const KEYBOARD_MENU_KEY = 'keyboard'

/**
 * Point BlockNote's table-handle state at `cell` before a menu reads it.
 *
 * `TableHandleMenu` and `TableCellMenu` take no target: every item reads
 * `rowIndex` / `colIndex` straight off `TableHandlesExtension`'s store, which
 * its ProseMirror plugin view fills from its own `mousemove` listener. A nub
 * sits ON a border line shared by two cells, so the cell the pointer last
 * crossed is not reliably the cell the nub belongs to — and a menu reading the
 * wrong one would act on the neighbour with nothing on screen to show it.
 *
 * Replaying a `mousemove` on the nub's own cell is the extension's own way in:
 * it moves the plugin VIEW's state, not just the store, so the re-emit that
 * follows the menu's own edit still names this cell. `freezeHandles()` then
 * pins it for as long as the menu is open.
 *
 */
function pointExtensionAtCell(cell: HTMLTableCellElement): void {
  const rect = cell.getBoundingClientRect()
  cell.dispatchEvent(
    new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    })
  )
}

/** The six-dot drag glyph. Vertical bars use it upright, column bars rotate it. */
const DragDots: FC = () => (
  <svg viewBox="0 0 20 20" className="memry-table-handle-icon" aria-hidden="true" focusable="false">
    <path d="M6.25 4a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 0 0-2.5 0m5 0a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 0 0-2.5 0m1.25 7.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5M6.25 10a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 0 0-2.5 0m6.25 7.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5M6.25 16a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 0 0-2.5 0" />
  </svg>
)

function useTableHandleInput(
  container: HTMLElement | null,
  onKeyDown: (event: KeyboardEvent) => void,
  onPointerMotion: (event: PointerEvent) => void,
  onPointerLeave: () => void
): void {
  const keyDown = useEffectEvent(onKeyDown)
  const pointerMotion = useEffectEvent(onPointerMotion)
  const pointerLeave = useEffectEvent(onPointerLeave)

  useEffect(() => {
    if (!container) return undefined
    const listeners = new AbortController()
    const { signal } = listeners
    container.addEventListener('keydown', keyDown, { capture: true, signal })
    container.addEventListener('pointerover', pointerMotion, { signal })
    container.addEventListener('pointermove', pointerMotion, { signal })
    container.addEventListener('pointerleave', pointerLeave, { signal })
    return () => listeners.abort()
  }, [container])
}

interface TableBorderHandlesProps {
  /** The `.bn-container` the editor renders into. */
  containerEl: HTMLElement | null
}

export const TableBorderHandles: FC<TableBorderHandlesProps> = ({ containerEl }) => {
  const editor = useBlockNoteEditor()
  const components = useComponentsContext()
  const tableHandles = useExtension(TableHandlesExtension)

  const { t } = useT('notes')
  const hoveredCellRef = useRef<HTMLTableCellElement | null>(null)
  /**
   * The cell the caret is in — the one the resize shield covers.
   *
   * Kept beside `focusRing` rather than inside it because it is read from a
   * DOM listener, where a state value would be the one captured when the
   * listener was installed.
   */
  const focusCellRef = useRef<HTMLTableCellElement | null>(null)
  const focusCellPosRef = useRef<number | null>(null)
  const lastFocusStateRef = useRef<EditorState | null>(null)
  const [geometry, setGeometry] = useState<Geometry | null>(null)
  const [focusRing, setFocusRing] = useState<FocusRing | null>(null)
  const keyboardTriggerRef = useRef<HTMLButtonElement | null>(null)
  /**
   * The bar whose menu is open, or null. While a menu is open the bars are
   * pinned to the cell it was opened from: the pointer is over the menu, which
   * is portalled outside the editor, so the plain hover bookkeeping would tear
   * the overlay down and take the open menu with it.
   */
  const [openBar, setOpenBar] = useState<string | null>(null)
  const handleId = useId()
  const { begin: beginReorder, drag, isPressed } = useTableReorderGesture()
  const clearHover = useCallback((): void => {
    hoveredCellRef.current = null
    setGeometry(null)
  }, [])

  /**
   * BlockNote's components, with the menu dropdown moved out of the table.
   *
   * `@blocknote/shadcn` renders `Generic.Menu.Dropdown` with no portal, so a
   * menu opened from a trigger inside `.tableWrapper` mounts inside it — and
   * `@blocknote/core`'s stylesheet makes that wrapper `overflow-x: auto;
   * overflow-y: hidden; position: relative`, the table's own scroll container.
   * A menu mounted there is clipped to the table's box, sits below BlockNote's
   * own UI layers, and never becomes the topmost element under the pointer, so
   * it comes up behind the text with a caret cursor over it.
   *
   * BlockNote does not fix this with a portal: its own table handles simply
   * live in `.bn-container`, outside the wrapper. This moves the dropdown there
   * too. Only the DROPDOWN moves — the nubs stay in the wrapper, because they
   * are drawn on the table's border lines and have to scroll and clip with it.
   * React context reaches through a portal, so the dropdown keeps the menu
   * context of the trigger it was opened from and stays anchored to it.
   */
  const menuComponents = useMemo(() => {
    if (!components || !containerEl) return components

    const Dropdown = components.Generic.Menu.Dropdown
    // oxlint-disable-next-line react/no-unstable-nested-components -- render-prop/component closes over per-render state; its identity is held stable by the surrounding memo or state initializer
    const PortalledDropdown: FC<{ className?: string; children?: ReactNode; sub?: boolean }> = (
      props
    ) =>
      createPortal(
        <Dropdown {...props} className={[props.className, MENU_CLASS].filter(Boolean).join(' ')} />,
        containerEl
      )

    return {
      ...components,
      Generic: {
        ...components.Generic,
        Menu: { ...components.Generic.Menu, Dropdown: PortalledDropdown }
      }
    }
  }, [components, containerEl])

  const remeasure = useCallback((): void => {
    const cell = hoveredCellRef.current
    setGeometry(cell?.isConnected ? measure(cell) : null)
  }, [])

  const remeasureFocus = useCallback((): void => {
    const cell = focusCellRef.current
    const next = cell?.isConnected ? measureFocus(cell) : null
    setFocusRing((prev) => (sameFocusRing(prev, next) ? prev : next))
  }, [])

  /**
   * Find the cell the caret is in, from the editor's own selection.
   *
   * Not `:focus-within` and not prosemirror-tables' `.selectedCell`: the
   * contenteditable is the editor root, so no `<td>` is ever the focused
   * element, and `.selectedCell` is only set for a cell SELECTION, never for a
   * collapsed caret. The selection is the only thing that knows.
   */
  const resolveFocus = useCallback((): void => {
    const view = getLiveProseMirrorView(editor)
    if (!view) {
      lastFocusStateRef.current = null
      focusCellPosRef.current = null
      focusCellRef.current = null
      // oxlint-disable-next-line react/set-state-in-effect -- state resets when its input changes; render-time derivation would need previous-value tracking
      setFocusRing((prev) => (prev === null ? prev : null))
      return
    }
    if (lastFocusStateRef.current === view.state) return
    lastFocusStateRef.current = view.state

    const selection = view.state.selection
    if (selection.$from) {
      const cellPos = findTableCellPos(selection)
      if (cellPos === null) {
        if (focusCellPosRef.current === null && focusCellRef.current === null) return
        focusCellPosRef.current = null
        focusCellRef.current = null
        setFocusRing((prev) => (prev === null ? prev : null))
        return
      }
      // Typing within the same connected cell leaves its identity unchanged;
      // the ResizeObserver on the table and cell owns remeasurement on growth.
      if (cellPos === focusCellPosRef.current && focusCellRef.current?.isConnected) {
        return
      }
      focusCellPosRef.current = cellPos
    } else {
      focusCellPosRef.current = null
    }

    const { node } = view.domAtPos(selection.from)
    const element = node instanceof Element ? node : node.parentElement
    const cell = element?.closest<HTMLTableCellElement>(CELL_SELECTOR) ?? null
    focusCellRef.current = cell
    const next = cell ? measureFocus(cell) : null
    setFocusRing((prev) => (sameFocusRing(prev, next) ? prev : next))
  }, [editor])

  // Selection covers arrow keys and clicking from one cell to another; change
  // covers typing, which both moves the caret and grows the cell it is in.
  useEditorSelectionChange(resolveFocus, editor)
  useEditorChange(resolveFocus, editor)
  useEffect(resolveFocus, [resolveFocus])

  const handleOpenChange = useCallback(
    (barKey: string, open: boolean): void => {
      if (open) {
        tableHandles.freezeHandles()
        setOpenBar(barKey)
        return
      }

      if (openBar !== barKey) return
      tableHandles.unfreezeHandles()
      setOpenBar(null)
      // Drop the pin rather than hold bars up over a cell the pointer may have
      // left while the menu was covering it; the next hover raises them again.
      clearHover()
      editor.focus()
    },
    [clearHover, editor, openBar, tableHandles]
  )

  /**
   * Open the row/column menu on the caret's cell, from the keyboard.
   *
   * The nubs are raised by hover and are not in the tab order, so without this
   * every row and column action is mouse-only — a keyboard-only user cannot add
   * a row or delete a column at all (#1661), and neither can a touch user, who
   * has no hover either.
   *
   * Aiming is the same as the mouse path's: replay a `mousemove` on the cell so
   * `TableHandlesExtension`'s own plugin view names it, then freeze while the
   * menu is up. The menu's items read their row and column indices from that
   * state, not from a prop.
   *
   * Opening it is a synthetic `click` on the anchor, not a synthetic `Enter`:
   * the anchor lives inside the table, so a bubbling `Enter` reaches
   * ProseMirror's own keydown handler on the way out and splits the block under
   * the caret. ProseMirror has no `click` handler, so a click is inert there.
   *
   * It is a click and not the `pointerdown` this used to send because
   * `@blocknote/shadcn` 0.54 builds its menus on Base UI, not Radix. Base UI's
   * trigger opens on `mousedown` for a pointer and on `click` when no pointer
   * preceded it, which is exactly the keyboard case; a lone `pointerdown` only
   * records a pointer type and opens nothing.
   */
  const openKeyboardMenu = useCallback((): boolean => {
    const cell = focusCellRef.current
    const trigger = keyboardTriggerRef.current
    if (!cell?.isConnected || !trigger) return false

    pointExtensionAtCell(cell)
    tableHandles.freezeHandles()
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    return true
  }, [tableHandles])

  const handleKeyboardOpenChange = useCallback(
    (open: boolean): void => {
      if (open) {
        // Same pin as a nub's menu: hover bookkeeping must not tear anything
        // down while this menu, portalled outside the editor, holds the pointer.
        setOpenBar(KEYBOARD_MENU_KEY)
        return
      }

      tableHandles.unfreezeHandles()
      setOpenBar(null)
      // Focus is handed back by `handBackFocus`, not from here: Base UI
      // restores it on its own schedule, and a `focus()` racing that lands
      // nowhere.
    },
    [tableHandles]
  )

  /**
   * Where the focus goes when the keyboard menu closes: the keyboard menu's
   * `finalFocus`, which Base UI calls in its own focus-return step.
   *
   * By default Base UI returns the focus to the trigger, a box over a cell that
   * no caret can live in. Passing it on from that box's `focus` event failed
   * whenever the window did not hold the OS focus: Chromium (WebView2) holds a
   * page's focus events until its window is focused, so the focus stayed on the
   * box (#4213, the Windows e2e). This focuses the editor itself instead, and
   * ProseMirror puts its caret back where the menu was opened, since the
   * selection never moved; that is what `Escape` has to do.
   *
   * Only when the focus is still in the menu, on the box, or nowhere: a click
   * that closed the menu by focusing something else keeps that focus. Returns
   * false so Base UI focuses nothing after it.
   */
  const handBackFocus = useCallback((): boolean => {
    const active = document.activeElement
    const stranded =
      !active ||
      active === document.body ||
      active === keyboardTriggerRef.current ||
      active.closest('.memry-table-keyboard-menu') !== null
    if (stranded) editor.focus()
    return false
  }, [editor])

  /**
   * Whether an open menu still pins the overlay.
   *
   * A menu's table can be replaced under it (a document swap, an undo, a synced
   * edit), which unmounts the menu along with its wrapper and never reports it
   * closed. That is the ordinary path, not a race: BlockNote 0.54's colour items
   * leave the cell menu open after a pick. A pin whose cell is gone is dropped
   * here; kept, it would hold every hover off and no handle would show again in
   * this editor.
   */
  const isMenuPinned = useCallback((): boolean => {
    const pinned = openBar
    if (!pinned) return false
    const anchor =
      pinned === KEYBOARD_MENU_KEY ? keyboardTriggerRef.current : hoveredCellRef.current
    if (anchor?.isConnected) return true
    setOpenBar(null)
    tableHandles.unfreezeHandles()
    return false
  }, [openBar, tableHandles])

  const updateHover = useCallback(
    (target: Element | null): void => {
      if (!target || !containerEl?.contains(target)) {
        clearHover()
        return
      }
      // A bar sits on a border line, which is outside every cell — a pointer
      // that reaches one must not read as "the table was left".
      if (target.closest(`[${OVERLAY_ATTR}]`)) return

      // The shield stands ON the focused cell's inline-end border, which is
      // where that cell's own nub is. It is a sibling of the table, not a
      // `<td>`, so the plain lookup answers "no cell" and takes the bars down
      // the moment the pointer approaches the very control the shield exists
      // to protect — the reason a focused cell's nub was unreachable while an
      // unfocused one was easy.
      const shielded = target.closest(`[${SHIELD_ATTR}]`) !== null
      const focusCell = focusCellRef.current
      const cell = shielded
        ? focusCell?.isConnected
          ? focusCell
          : null
        : target.closest<HTMLTableCellElement>(CELL_SELECTOR)
      if (cell === hoveredCellRef.current) return
      hoveredCellRef.current = cell
      setGeometry(cell ? measure(cell) : null)
    },
    [clearHover, containerEl]
  )

  useTableHandleInput(
    containerEl,
    (event) => {
      if (isPressed() || isMenuPinned() || !isTableMenuShortcut(event)) return
      if (!openKeyboardMenu()) return
      // Capture before ProseMirror so Mod+Shift+Enter doesn't also split the cell.
      event.preventDefault()
      event.stopPropagation()
    },
    (event) => {
      if (isPressed() || isMenuPinned()) return
      if (event.target instanceof Element) updateHover(event.target)
    },
    () => {
      if (isPressed() || isMenuPinned()) return
      clearHover()
    }
  )

  // A column drag-resize, a window resize or a row growing under typing all
  // move the border lines the bars and the ring are pinned to.
  const table = geometry?.wrapper.querySelector('table') ?? null
  useEffect(() => {
    if (!table) return undefined
    const observer = new ResizeObserver(remeasure)
    observer.observe(table)
    return () => observer.disconnect()
  }, [table, remeasure])

  const focusTable = focusRing?.wrapper.querySelector('table') ?? null
  const focusCell = focusRing?.cell ?? null
  useEffect(() => {
    if (!focusTable && !focusCell) return undefined
    const observer = new ResizeObserver(remeasureFocus)
    if (focusTable) observer.observe(focusTable)
    if (focusCell) observer.observe(focusCell)
    return () => observer.disconnect()
  }, [focusTable, focusCell, remeasureFocus])

  let handles: ReactNode = null
  if (geometry && menuComponents) {
    const { Root, Trigger, Divider } = menuComponents.Generic.Menu
    const targetCell = geometry.cell
    const view = getLiveProseMirrorView(editor)
    const reorderView = hasLogicalTableOrder(view) ? view : null
    handles = createPortal(
      <ComponentsContext.Provider value={menuComponents}>
        <div
          data-memry-table-handles=""
          className="memry-table-handles"
          data-table-reorder={reorderView ? '' : undefined}
          data-reordering={reorderView ? drag?.axis : undefined}
          contentEditable={false}
          suppressContentEditableWarning
          // Pointer-only, by design: the bars are raised by hover and are not
          // in the tab order, so announcing them would offer a control no
          // keyboard can reach. The keyboard has its own way to the same
          // actions — see `keyboardMenu` below.
          aria-hidden="true"
        >
          {reorderView && drag?.line && (
            <div className="memry-table-drop-line" data-axis={drag.axis} style={drag.line} />
          )}
          {geometry.bars.map((bar) => {
            const draggable = reorderView && bar.kind !== 'cell'
            const id = `${handleId}-${bar.kind}`
            const onOpenChange = (open: boolean) => handleOpenChange(bar.key, open)
            const button = (
              <button
                type="button"
                tabIndex={-1}
                className="memry-table-handle-control"
                data-memry-table-handle={bar.kind}
                data-row-index={bar.rowIndex}
                data-col-index={bar.colIndex}
                onPointerDown={(event) => {
                  if (event.button !== 0 || !reorderView || bar.kind === 'cell') return
                  if (isMenuPinned()) return
                  beginReorder({
                    event,
                    view: reorderView,
                    writer: editor,
                    axis: bar.kind,
                    cell: targetCell,
                    openMenu: () => {
                      pointExtensionAtCell(targetCell)
                      onOpenChange(true)
                    },
                    updateHover
                  })
                }}
                onMouseDownCapture={(event) => {
                  if (draggable && isPressed()) {
                    event.preventDefault()
                    event.stopPropagation()
                  }
                }}
                onClickCapture={(event) => {
                  if (draggable || !targetCell.isConnected) event.stopPropagation()
                  else pointExtensionAtCell(targetCell)
                }}
                onMouseDown={(event) => {
                  event.preventDefault()
                  if (draggable) event.stopPropagation()
                }}
              >
                <span className="memry-table-handle-pill">
                  <DragDots />
                </span>
              </button>
            )
            const items =
              bar.kind === 'cell' ? (
                <TableCellMenu>
                  <SplitButton />
                  <ColorPickerButton />
                  <Divider />
                  <TableLineActions cell={targetCell} axis="row" />
                  <Divider />
                  <TableLineActions cell={targetCell} axis="column" />
                </TableCellMenu>
              ) : (
                <TableHandleMenu orientation={bar.kind} />
              )
            return (
              <div
                key={bar.key}
                className="memry-table-handle"
                data-memry-table-bar={bar.kind}
                data-orientation={bar.orientation}
                style={
                  {
                    insetInlineStart: `${bar.inlineStart}px`,
                    insetBlockStart: `${bar.blockStart}px`,
                    '--memry-table-handle-length': `${bar.length}px`,
                    '--memry-table-handle-thickness': `${BAR_THICKNESS}px`
                  } as CSSProperties
                }
              >
                {draggable ? (
                  <HandleMenuRoot
                    modal={false}
                    open={openBar === bar.key}
                    triggerId={id}
                    onOpenChange={onOpenChange}
                  >
                    <HandleMenuTrigger id={id} render={button} />
                    {items}
                  </HandleMenuRoot>
                ) : (
                  <Root onOpenChange={onOpenChange}>
                    <Trigger>{button}</Trigger>
                    {items}
                  </Root>
                )}
              </div>
            )
          })}
        </div>
      </ComponentsContext.Provider>,
      geometry.wrapper
    )
  }

  /**
   * The keyboard's way into the row and column actions.
   *
   * One menu rather than the pointer's two, because a keyboard has no cell to
   * point at: the caret's cell names both a row and a column at once, so both
   * sets of actions belong in the menu that cell opens. The items are
   * `TableLineActions`, so a cell selection over several rows or columns is
   * deleted or matched with as many new ones in one go.
   *
   * Mounted for as long as the caret is in a cell, not raised by the shortcut:
   * Radix opens a dropdown from an event on its trigger, so the trigger has to
   * already be there when the key is pressed. It is a box over that cell which
   * takes no pointer events and paints nothing — the cell under it is still
   * being typed in.
   */
  let keyboardMenu: ReactNode = null
  if (focusRing && menuComponents) {
    const { Root, Trigger, Divider, Label } = menuComponents.Generic.Menu
    // 1-based: the row and column a person counts, not the array index.
    const position = { row: focusRing.rowIndex + 1, column: focusRing.colIndex + 1 }
    keyboardMenu = createPortal(
      <ComponentsContext.Provider value={menuComponents}>
        <Root onOpenChange={handleKeyboardOpenChange}>
          <Trigger>
            <button
              ref={keyboardTriggerRef}
              type="button"
              tabIndex={-1}
              className="memry-table-keyboard-anchor"
              data-memry-table-keyboard-anchor=""
              data-row-index={focusRing.rowIndex}
              data-col-index={focusRing.colIndex}
              contentEditable={false}
              suppressContentEditableWarning
              // Radix names the dropdown after its trigger, so the row and
              // column reach a screen reader as the menu's own name.
              aria-label={t('editor.table.keyboardMenuAria', position)}
              style={{
                insetInlineStart: `${focusRing.inlineStart}px`,
                insetBlockStart: `${focusRing.blockStart}px`,
                inlineSize: `${focusRing.inlineSize}px`,
                blockSize: `${focusRing.blockSize}px`
              }}
            />
          </Trigger>
          {/* The shadcn popup itself, not BlockNote's `Generic.Menu.Dropdown`,
            which forwards className and nothing else: `finalFocus` has to
            reach Base UI. The class also names this menu in the E2E. */}
          <KeyboardMenuPopup
            container={editor.portalElement}
            className={`bn-table-handle-menu memry-table-keyboard-menu ${MENU_CLASS}`}
            finalFocus={handBackFocus}
          >
            <Label>{t('editor.table.keyboardMenuTitle', position)}</Label>
            <TableLineActions cell={focusRing.cell} axis="row" />
            <Divider />
            <TableLineActions cell={focusRing.cell} axis="column" />
            <TableReorderActions cell={focusRing.cell} />
          </KeyboardMenuPopup>
        </Root>
      </ComponentsContext.Provider>,
      focusRing.wrapper
    )
  }

  return (
    <>
      {focusRing &&
        createPortal(
          <div
            className="memry-table-cell-focus"
            data-memry-table-cell-focus=""
            data-row-index={focusRing.rowIndex}
            data-col-index={focusRing.colIndex}
            contentEditable={false}
            suppressContentEditableWarning
            aria-hidden="true"
            style={{
              insetInlineStart: `${focusRing.inlineStart}px`,
              insetBlockStart: `${focusRing.blockStart}px`,
              inlineSize: `${focusRing.inlineSize}px`,
              blockSize: `${focusRing.blockSize}px`
            }}
          />,
          focusRing.wrapper
        )}
      {focusRing &&
        createPortal(
          <div
            className="memry-table-resize-shield"
            data-memry-table-resize-shield=""
            contentEditable={false}
            suppressContentEditableWarning
            aria-hidden="true"
            onPointerDown={stopEvent}
            onMouseDown={stopEvent}
            onMouseMove={stopEvent}
            style={{
              insetInlineStart: `${focusRing.inlineStart + focusRing.inlineSize - RESIZE_SHIELD_WIDTH / 2}px`,
              insetBlockStart: `${focusRing.blockStart}px`,
              inlineSize: `${RESIZE_SHIELD_WIDTH}px`,
              blockSize: `${focusRing.blockSize}px`
            }}
          />,
          focusRing.wrapper
        )}
      {handles}
      {keyboardMenu}
    </>
  )
}
