import type { Plugin } from '@tiptap/pm/state'
import { registerEditorPlugins } from './register-editor-plugin'
import { createWikiLinkCardPlugin } from './wiki-link-card-plugin'
import { createAnchorVisibilityPlugin } from './portal/anchor-visibility-plugin'
import { createBlockDirectionPlugin } from './block-direction-plugin'
import { createPortalTrailingParagraphPlugin } from './portal/portal-trailing-paragraph-plugin'

export function createNotePlugins(): [Plugin, ...Plugin[]] {
  return [
    createWikiLinkCardPlugin(),
    createAnchorVisibilityPlugin(),
    createBlockDirectionPlugin(),
    createPortalTrailingParagraphPlugin()
  ]
}

export function registerNotePlugins(editor: unknown) {
  return registerEditorPlugins(editor, createNotePlugins())
}
