// #4470: native menu routing must not pick a lazily mounted portal over the restored host.
import { join } from 'node:path'
import { readOrNull } from '../../harness/attachment-sync'
import { invokeTest } from '../../harness/invoke-test'
import { NOTE_TITLE, createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import { passOverDocument } from '../../harness/seeded-note'
import { restart } from '../../harness/tauri-lifecycle'
import { expect, test } from '../../harness/test'

const WAIT = { timeout: 30_000 }
const HOST = '[data-pane-active="true"]'
const EDITOR = '.bn-editor[contenteditable="true"]'
const WINDOW = '[data-portal-window]'
const FENCE = '```memry-portal'
// The two headerless rows get an empty Markdown header and one dash per empty column.
const TABLE = ['|   |   |', '| - | - |', '|   |   |', '|   |   |']
// Insertion gives a durable change even if the restored host's cursor block differs by platform.
const INSERT_TABLE = 'editor.insertTable'

// Only the inserted table contains pipes in these notes. Keep intervening lines so
// a split table, an extra row or a second table cannot pass as a single insertion.
function tableLines(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/)
  const hasPipe = (line: string) => line.includes('|')
  const first = lines.findIndex(hasPipe)
  return first === -1 ? [] : lines.slice(first, lines.findLastIndex(hasPipe) + 1)
}

interface AppWindow {
  label: string
  focused: boolean
  visible: boolean
  answersFlush: boolean
}

interface MenuItem {
  id: string | null
  children: MenuItem[]
}

const hasInsertTable = (items: MenuItem[]): boolean =>
  items.some((item) => item.id === INSERT_TABLE || hasInsertTable(item.children))

/** Same window policy as menu::target_window. A background but sole visible main is allowed. */
function menuTarget(windows: AppWindow[]): string | null {
  const appWindows = windows.filter(
    ({ label }) => label === 'main' || label === 'sticky' || label.startsWith('e2e-')
  )
  if (
    !appWindows.some(
      ({ label, visible, answersFlush }) => label === 'main' && visible && answersFlush
    )
  ) {
    return null
  }
  const visible = appWindows.filter((window) => window.visible)
  return (
    appWindows.find((window) => window.focused)?.label ??
    (visible.length === 1 ? visible[0].label : null)
  )
}

test('the restored tab menu edits the host, then the explicitly focused portal source', async ({
  app,
  page,
  testVaultPath
}) => {
  test.setTimeout(180_000)
  await vaultOpen(page)
  const sourceText = 'Source paragraph inside the portal'
  const hostText = 'Host paragraph outside the portal'
  const source = await createNote(page, { title: 'Portal menu source', content: sourceText })
  const host = await createNote(page, {
    title: 'Portal menu host',
    content: [hostText, '', FENCE, JSON.stringify({ v: 1, note: source.id }), '```'].join('\n')
  })
  const body = (path: string) => readOrNull(join(testVaultPath, path)) ?? ''
  const tableIn = (path: string) => tableLines(body(path))
  const activePane = page.locator(HOST)
  const portal = activePane.locator(WINDOW)
  const portalEditor = portal.locator(EDITOR)
  const portalParagraph = portalEditor.locator('.bn-block-content').filter({ hasText: sourceText })
  const readyForMenu = () =>
    expect
      .poll(async () => menuTarget(await invokeTest<AppWindow[]>(app, 'e2e_windows')), WAIT)
      .toBe('main')
  const flush = async () => {
    expect(await invokeTest<boolean>(app, 'e2e_request_flush', { label: 'main' })).toBe(true)
    await Promise.all([passOverDocument(app, host.id), passOverDocument(app, source.id)])
  }
  const activate = () => invokeTest(app, 'e2e_menu_activate', { id: INSERT_TABLE })

  await openFromSidebar(page, host)
  await expect(portalParagraph).toBeVisible(WAIT)
  await flush()
  await expect.poll(() => body(host.path), WAIT).toContain(FENCE)
  await expect.poll(() => body(source.path), WAIT).toContain(sourceText)

  await restart(app)
  await vaultOpen(page)
  // This must be the restored host; clicking its editor or reopening the tab would hide the bug.
  await expect(activePane.locator(NOTE_TITLE)).toHaveValue(host.title, WAIT)
  await expect(portalEditor).toHaveCount(1, WAIT)
  await expect(portalParagraph).toBeVisible(WAIT)
  await readyForMenu()
  await expect
    .poll(async () => hasInsertTable(await invokeTest<MenuItem[]>(app, 'e2e_menu_tree')), WAIT)
    .toBe(true)
  await expect
    .poll(
      () =>
        page.evaluate(
          (selector: string) => Boolean(document.activeElement?.closest(selector)),
          EDITOR
        ),
      WAIT
    )
    .toBe(false)

  const sourceBefore = body(source.path)
  expect(sourceBefore).toContain(sourceText)
  expect([tableIn(host.path), tableIn(source.path)]).toEqual([[], []])
  await activate()
  await expect.poll(() => [tableIn(host.path), tableIn(source.path)], WAIT).toEqual([TABLE, []])
  await flush()
  expect(body(source.path)).toBe(sourceBefore)
  const hostWithTable = body(host.path)
  expect(tableLines(hostWithTable)).toEqual(TABLE)
  expect(hostWithTable).toContain(hostText)
  expect(hostWithTable).toContain(FENCE)

  // Click a real visible block and wait for the inner contenteditable to own DOM focus.
  // Do not focus via script or pull an editor out of the debug window global.
  await readyForMenu()
  await portalParagraph.click()
  await expect
    .poll(() => portalEditor.evaluate((element) => element.contains(document.activeElement)), WAIT)
    .toBe(true)
  await activate()
  await expect.poll(() => tableIn(source.path), WAIT).toEqual(TABLE)
  await flush()
  const sourceWithTable = body(source.path)
  expect(tableLines(sourceWithTable)).toEqual(TABLE)
  expect(sourceWithTable).toContain(sourceText)
  expect(body(host.path)).toBe(hostWithTable)
})
