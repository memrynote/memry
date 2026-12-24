import { NOTE_EDITOR, vaultOpen } from '../../harness/notes'
import { openInEditor, seedVaultFile } from '../../harness/seeded-note'
import { expect, test } from '../../harness/test'

test('the first code line stays below the toolbar without shifting on hover', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const title = 'Code toolbar layout'
  const line = 'const message = "' + 'long line '.repeat(14) + '"'
  seedVaultFile(testVaultPath, title, 'Example\n\n```typescript\n' + line + '\n```')
  await openInEditor(page, title)

  const editor = page.locator(NOTE_EDITOR).first()
  const block = editor.locator('[data-content-type="codeBlock"]')
  const code = block.locator('pre code')
  await expect(code).toContainText(line)
  const toolbar = page.locator('[data-memry-code-toolbar]')
  const firstLineTop = () =>
    code.evaluate((element: HTMLElement) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getClientRects()[0].top
    })

  await editor.locator('[data-content-type="paragraph"]').first().hover()
  await expect(toolbar).toHaveCount(0)
  const idleTop = await firstLineTop()
  await block.hover()
  await expect(toolbar).toBeVisible()
  const bottom = await toolbar.evaluate(
    (element: HTMLElement) => element.getBoundingClientRect().bottom
  )
  expect(await firstLineTop()).toBe(idleTop)
  expect(idleTop).toBeGreaterThanOrEqual(bottom)
})
