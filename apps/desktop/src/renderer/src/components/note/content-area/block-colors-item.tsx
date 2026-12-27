/**
 * The drag-handle menu's Colors submenu.
 *
 * BlockNote's stock `BlockColorsItem` colours only the block whose handle was
 * clicked. This one colours the whole marquee selection when that block is part
 * of it, as Turn into does, so a run of selected blocks takes one colour in one
 * step (and one undo). Its picker matches BlockNote's: the same colour names,
 * which persist as the `textColor` / `backgroundColor` block props, the same
 * labels, and the same `text-color-*` / `background-color-*` test hooks.
 *
 * @module note/content-area/block-colors-item
 */

/* oxlint-disable typescript/no-explicit-any -- BlockNote types the side menu's
   editor as `<any, any, any>`; see block-side-menu.tsx. */

import type { ReactNode } from 'react'
import {
  useBlockNoteEditor,
  useComponentsContext,
  useDictionary,
  useExtensionState
} from '@blocknote/react'
import { SideMenuExtension } from '@blocknote/core/extensions'
import { updateBlocksBatch } from './block-batch-ops'
import { getMarqueeSelectedBlocks } from './marquee-block-registry'

type ColorProp = 'textColor' | 'backgroundColor'
type ColorBlock = { id: string; type: string; props?: Record<string, unknown> }

/** BlockNote's colour names, in its picker order. */
const COLORS = [
  'default',
  'gray',
  'brown',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink'
] as const

function hasColorProp(editor: any, block: ColorBlock, prop: ColorProp): boolean {
  return Boolean(editor.schema.blockSchema[block.type]?.propSchema?.[prop])
}

/**
 * Blocks a colour from `block`'s handle applies to: the whole marquee selection
 * when the block is in it, otherwise the block alone.
 */
function colorTargets(editor: any, block: ColorBlock): ColorBlock[] {
  const selected = getMarqueeSelectedBlocks<ColorBlock>(editor)
  return selected?.some((each) => each.id === block.id) ? selected : [block]
}

export function BlockColorsItem({ children }: { children: ReactNode }) {
  const Components = useComponentsContext()!
  const dict = useDictionary()
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useExtensionState(SideMenuExtension, {
    editor,
    selector: (state) => state?.block
  }) as ColorBlock | undefined

  if (!block) return null
  const sections = (['textColor', 'backgroundColor'] as const).filter((prop) =>
    hasColorProp(editor, block, prop)
  )
  if (sections.length === 0) return null

  // Blocks without the prop (a table's background, say) drop out of the
  // selection; one transaction, so one undo reverts every block.
  const setColor = (prop: ColorProp, color: string): void => {
    const targets = colorTargets(editor, block).filter((each) => hasColorProp(editor, each, prop))
    updateBlocksBatch(
      editor,
      targets.map((each) => each.id),
      { props: { [prop]: color } }
    )
  }

  return (
    <Components.Generic.Menu.Root position="right" sub={true}>
      <Components.Generic.Menu.Trigger sub={true}>
        <Components.Generic.Menu.Item className="bn-menu-item" subTrigger={true}>
          {children}
        </Components.Generic.Menu.Item>
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown
        sub={true}
        className="bn-menu-dropdown bn-color-picker-dropdown"
      >
        {sections.map((prop) => {
          const kind = prop === 'textColor' ? 'text' : 'background'
          const current = block.props?.[prop] ?? 'default'
          return [
            <Components.Generic.Menu.Label key={`${kind}-title`}>
              {kind === 'text' ? dict.color_picker.text_title : dict.color_picker.background_title}
            </Components.Generic.Menu.Label>,
            ...COLORS.map((color) => (
              <Components.Generic.Menu.Item
                key={`${kind}-color-${color}`}
                data-test={`${kind}-color-${color}`}
                icon={
                  <div
                    className="bn-color-icon"
                    data-text-color={kind === 'text' ? color : 'default'}
                    data-background-color={kind === 'background' ? color : 'default'}
                    style={COLOR_ICON_STYLE}
                  >
                    {SWATCH_GLYPH}
                  </div>
                }
                checked={current === color}
                onClick={() => setColor(prop, color)}
              >
                {dict.color_picker.colors[color]}
              </Components.Generic.Menu.Item>
            ))
          ]
        })}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  )
}

/**
 * The sample letter BlockNote's `ColorIcon` paints in each colour. A swatch,
 * not copy: the item's label names the colour, so it is not translated.
 */
const SWATCH_GLYPH = 'A'

/** BlockNote's `ColorIcon` at the 18px its block menu uses. */
const COLOR_ICON_STYLE = {
  pointerEvents: 'none',
  fontSize: '13.5px',
  height: '18px',
  lineHeight: '18px',
  textAlign: 'center',
  width: '18px'
} as const
