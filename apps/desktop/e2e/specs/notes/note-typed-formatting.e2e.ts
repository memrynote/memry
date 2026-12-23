// Markdown typed into a note is written as markdown and comes back as the same formatting, the
// case Electron's `notes.e2e.ts` T534 "should preserve formatting when editing" typed and never
// asserted (`expect(true)`, apps/desktop/tests/e2e/notes.e2e.ts:136-157). Each line is typed as a
// user types it, so BlockNote's input rules make the blocks (`# `, `## `, `- `, `> `, `1. `,
// a ``` fence with a language, `---`) and Tiptap's mark rules the styles (`**`, `*`, `` ` ``,
// `~~`). The file bytes below the frontmatter are the assertion: ATX headings, a tight `-`
// list, `*` emphasis and a divider spelled `***` (`bn/html_to_md`, as the serialize vectors
// write it), one blank line between blocks and no final newline, as a new note's body ends
// (`serializeParsedMarkdownNote`). The save leaves the frontmatter as the create wrote it, a
// write-back pass over the unchanged document leaves the whole file byte for byte, and after a
// restart the file is the same note and renders each format again. The
// divider is typed last: its input rule leaves the caret on a block with no text to type into.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { openNewNote, typeInEditor } from '../../harness/editor'
import { getNoteByPath, NOTE_EDITOR, openFromSidebar, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { passOverDocument, writebackDebug } from '../../harness/seeded-note'
import { vaultBody } from '../../harness/table'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'

const TIMEOUT = { timeout: 30_000 }

/** What is typed, one entry per keystroke run; `Enter` is the key between them. */
const KEYSTROKES: string[] = [
  '# Heading 1',
  'Enter',
  '## Heading 2',
  'Enter',
  '- List item 1',
  'Enter',
  'List item 2',
  'Enter',
  // Enter in an empty list item turns it into a paragraph.
  'Enter',
  '**Bold** and *italic*',
  'Enter',
  '`code` and ~~strike~~',
  'Enter',
  '> quote',
  'Enter',
  '1. first',
  'Enter',
  'Enter',
  // The fence rule fires on the space after the language.
  '```typescript ',
  'const x = 1',
  // Enter adds a line in a code block; the third, on two trailing newlines, drops them and
  // leaves the block.
  'Enter',
  'Enter',
  'Enter',
  '---'
]

const BODY = [
  '# Heading 1',
  '## Heading 2',
  '- List item 1\n- List item 2',
  '**Bold** and *italic*',
  '`code` and ~~strike~~',
  '> quote',
  '1. first',
  '```typescript\nconst x = 1\n```',
  '***'
].join('\n\n')

/** The file's frontmatter block, or '' when it has none. */
const frontmatterOf = (file: string): string => /^---\n[\s\S]*?\n---\n?/.exec(file)?.[0] ?? ''

async function typeKeystrokes(page: Page): Promise<void> {
  for (const run of KEYSTROKES) {
    if (run === 'Enter') await page.keyboard.press('Enter')
    else await typeInEditor(page, run)
  }
}

/** Each format the typed body holds, as the open editor renders it. */
async function expectRendered(page: Page): Promise<void> {
  const editor = page.locator(NOTE_EDITOR).first()
  await expect(editor.locator('h1')).toHaveText('Heading 1', TIMEOUT)
  await expect(editor.locator('h2')).toHaveText('Heading 2')
  await expect(editor.locator('[data-content-type="bulletListItem"]')).toHaveCount(2)
  await expect(editor.locator('strong')).toHaveText('Bold')
  await expect(editor.locator('em')).toHaveText('italic')
  await expect(editor.locator('s')).toHaveText('strike')
  await expect(editor.locator('[data-content-type="paragraph"] code')).toHaveText('code')
  await expect(editor.locator('blockquote')).toHaveText('quote')
  await expect(editor.locator('[data-content-type="numberedListItem"]')).toHaveCount(1)
  await expect(editor.locator('[data-content-type="codeBlock"] pre code')).toContainText(
    'const x = 1'
  )
  await expect(editor.locator('[data-content-type="divider"]')).toHaveCount(1)
}

test('markdown typed into a note is written as markdown and renders again after a restart', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const note = await openNewNote(page, `Typed Formatting ${Date.now()}`)
  const absPath = join(testVaultPath, note.path)
  const frontmatter = frontmatterOf(readFileSync(absPath, 'utf8'))

  await page.locator(NOTE_EDITOR).first().click()
  await typeKeystrokes(page)

  await expect.poll(() => vaultBody(testVaultPath, note.path), TIMEOUT).toBe(BODY)
  await expect
    .poll(async () => (await writebackDebug(app, note.id))?.pending ?? true, TIMEOUT)
    .toBe(false)
  expect((await writebackDebug(app, note.id))?.lastError).toBeNull()
  // The body save leaves the frontmatter as the create wrote it.
  const written = readFileSync(absPath, 'utf8')
  expect(frontmatterOf(written)).toBe(frontmatter)
  await expectRendered(page)

  // A pass over the unchanged document compares it with the file and writes nothing.
  await passOverDocument(app, note.id)
  expect(readFileSync(absPath, 'utf8')).toBe(written)

  await restart(app)
  await vaultOpen(page)
  // The file is still the same note.
  expect((await getNoteByPath(page, note.path))?.id).toBe(note.id)
  await openFromSidebar(page, note)
  await expectRendered(page)
  expect(readFileSync(absPath, 'utf8')).toBe(written)
})
