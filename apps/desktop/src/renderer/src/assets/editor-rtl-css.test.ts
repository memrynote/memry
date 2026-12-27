import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * BlockNote's stylesheet indents nested blocks with `margin-left` and draws the
 * quote bar with `border-left`; neither reads `dir`. jsdom has no cascade, so a
 * source-level read guards that the RTL mirror stays imported and keeps those rules.
 */
const ASSETS = dirname(fileURLToPath(import.meta.url))
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('editor RTL mirror', () => {
  it('is imported by main.css', () => {
    expect(readFileSync(join(ASSETS, 'main.css'), 'utf8')).toContain("@import './editor-rtl.css'")
  })

  it('indents nested blocks and moves the quote bar to the inline start', () => {
    const css = strip(readFileSync(join(ASSETS, 'editor-rtl.css'), 'utf8'))
    expect(css).toMatch(
      /\.bn-block-group \.bn-block-group:dir\(rtl\) \{[^}]*margin-inline-start: 24px/
    )
    expect(css).toMatch(
      /\[data-content-type='quote'\]:dir\(rtl\) blockquote \{[^}]*border-right: 3px/
    )
  })

  it('gives each line of a block its own direction, except in code', () => {
    const css = strip(readFileSync(join(ASSETS, 'editor-rtl.css'), 'utf8'))
    expect(css).toMatch(/\.bn-editor \.bn-inline-content,[^{]*\{[^}]*unicode-bidi: plaintext/)
    expect(css).toMatch(/\.bn-editor \.bn-inline-content \{[^}]*flex-grow: 1/)
    expect(css).toMatch(
      /\.bn-editor \.bn-block\[data-block-empty='true'\] > \.bn-block-content \.bn-inline-content \{[^}]*flex-grow: 0/
    )
    expect(css).toMatch(
      /\[data-content-type='codeBlock'\] \.bn-inline-content \{[^}]*unicode-bidi: normal/
    )
  })

  it('collapses empty standard textblocks without matching React node views like empty callouts', () => {
    const css = strip(readFileSync(join(ASSETS, 'editor-rtl.css'), 'utf8'))
    const match = css.match(/([^{}]+)\{[^}]*flex-grow:\s*0/)
    expect(match).not.toBeNull()
    const selector = match![1].trim()

    const editor = document.createElement('div')
    editor.className = 'bn-editor'
    editor.innerHTML = `
      <div class="bn-block" data-block-type="paragraph" data-block-empty="true">
        <div class="bn-block-content" data-content-type="paragraph">
          <p class="bn-inline-content"></p>
        </div>
      </div>
      <div class="bn-block" data-block-type="callout" data-block-empty="true">
        <div class="bn-react-node-view-renderer">
          <div class="bn-block-content" data-content-type="callout">
            <div class="callout-body"><div class="bn-inline-content flex-1"></div></div>
          </div>
        </div>
      </div>
    `
    const paragraphInline = editor.querySelector(
      '[data-content-type="paragraph"] .bn-inline-content'
    )!
    const calloutInline = editor.querySelector('[data-content-type="callout"] .bn-inline-content')!

    expect(paragraphInline.matches(selector)).toBe(true)
    expect(calloutInline.matches(selector)).toBe(false)
  })
})
