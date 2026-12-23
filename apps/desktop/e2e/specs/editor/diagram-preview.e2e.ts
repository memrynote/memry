// A mermaid fence opens as a diagram whose preview has a size (#6048). Under the shadcn theme
// the svg's `width="100%"` was reverted away, and WebKit laid the preview out at 0x0 while
// Chromium (Electron) showed it.
import { openNewNote } from '../../harness/editor'
import { NOTE_EDITOR, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

const MERMAID = '```mermaid\ngraph TD\n    A[Start] --> B[End]\n```'

interface Preview {
  width: number
  height: number
  labels: string[]
}

const preview = (page: Page): Promise<Preview | null> =>
  page.evaluate((editor: string) => {
    const svg = document.querySelector(
      `${editor} [data-content-type="diagram"] .bn-preview-container svg`
    )
    if (!svg) return null
    const { width, height } = svg.getBoundingClientRect()
    const labels = [...svg.querySelectorAll('text')]
      .map((label) => label.textContent?.trim() ?? '')
      .filter((label) => label !== '')
    return { width, height, labels }
  }, NOTE_EDITOR)

test('a mermaid diagram opened from its file shows a sized preview with its labels', async ({
  page
}) => {
  await vaultOpen(page)
  await openNewNote(page, `Mermaid ${Date.now().toString(36)}`, MERMAID)

  await expect
    .poll(
      async () => {
        const shown = await preview(page)
        return shown !== null && shown.width > 0 && shown.height > 0
      },
      { timeout: 20_000 }
    )
    .toBe(true)
  expect((await preview(page))?.labels).toEqual(['Start', 'End'])
})
