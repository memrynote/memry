// The native application menu is built from the shared command table (inv09 #8).
import { test, expect } from '../../harness/test'
import { invokeTest, sendTest } from '../../harness/invoke-test'
import { isAlive } from '../../harness/app-process'
import { withOsClipboard } from '../../harness/os-clipboard'
import { appReady } from '../../harness/app-ready'
import { invoke } from '../../harness/vault-commands'
import { pollUntil, readMainLog } from '../../harness/wait'
import { createNote, openFromSidebar, vaultOpen, NOTE_EDITOR } from '../../harness/notes'

interface MenuNode {
  kind: string
  id: string | null
  label: string
  accelerator: string | null
  children: MenuNode[]
}

function flatten(nodes: MenuNode[]): MenuNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)])
}

test('the menu lists File, Edit and Help with the command items', async ({ app }) => {
  const tree = await invokeTest<MenuNode[]>(app, 'e2e_menu_tree')
  const labels = new Set(tree.map((node) => node.label))
  for (const label of ['File', 'Edit', 'Insert', 'Format', 'View', 'Help']) {
    expect(labels.has(label)).toBe(true)
  }
  const ids = new Set(flatten(tree).map((node) => node.id))
  for (const id of ['nav.newNote', 'tabs.closeTab', 'help.documentation']) {
    expect(ids.has(id)).toBe(true)
  }
})

test('a context menu answers with the queued selection', async ({ app, page }) => {
  await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection: 'rename' })
  const chosen = await invoke<string | null>(page, 'shell_show_context_menu', {
    items: [{ id: 'rename', label: 'Rename' }]
  })
  expect(chosen).toBe('rename')
})

// On Linux `e2e_clipboard_write` leaves the app's GTK main loop owning the clipboard, as a copy in
// the page does, so a read on the main thread (where menu items run) would wait on itself.
test('the clipboard text reads back, and Paste and Match Style inserts it as plain text', async ({
  app,
  page
}) => {
  await appReady(page)
  const text = 'Plain <b>pasted</b> text'
  await withOsClipboard(async () => {
    await invokeTest(app, 'e2e_clipboard_write', { text })
    expect(await invoke<string>(page, 'shell_clipboard_read_text')).toBe(text)

    await page.evaluate(() => {
      const field = document.createElement('textarea')
      field.id = 'paste-target'
      document.body.append(field)
      field.focus()
    })
    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.pasteAndMatchStyle' })
    await expect(page.locator('#paste-target')).toHaveValue(text)
  })
})

// muda runs no edit role on GTK without its libxdo feature, so the shell runs Cut, Copy, Paste
// and Select All as WebKitGTK editing commands.
test('Linux: Select All, Copy, Cut and Paste in the Edit menu edit the focused field', async ({
  app,
  page
}) => {
  test.skip(process.platform !== 'linux', 'macOS and Windows run the edit roles natively')
  await appReady(page)
  const text = 'Text the Edit menu moves'
  await withOsClipboard(async () => {
    await invokeTest(app, 'e2e_clipboard_write', { text: 'before the copy' })
    await page.evaluate((value) => {
      for (const [id, initial] of [
        ['menu-source', value],
        ['menu-target', '']
      ]) {
        const field = document.createElement('textarea')
        field.id = id
        field.value = initial
        document.body.append(field)
      }
      document.getElementById('menu-source')?.focus()
    }, text)
    const clipboard = (): Promise<string | null> =>
      invokeTest<string | null>(app, 'e2e_clipboard_read')

    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.selectAll' })
    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.copy' })
    expect(await pollUntil(async () => (await clipboard()) === text)).toBe(true)
    await expect(page.locator('#menu-source')).toHaveValue(text)

    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.cut' })
    await expect(page.locator('#menu-source')).toHaveValue('')

    await page.evaluate(() => document.getElementById('menu-target')?.focus())
    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.paste' })
    await expect(page.locator('#menu-target')).toHaveValue(text)
  })
})

// The editor runs its own clipboard handlers on the copy, cut and paste events the WebKitGTK
// editing commands fire, as on the keys.
test('Linux: the Edit menu selects, copies, cuts and pastes in the note editor', async ({
  app,
  page
}) => {
  test.skip(process.platform !== 'linux', 'macOS and Windows run the edit roles natively')
  await vaultOpen(page)
  const line = `Menu editor line ${Date.now().toString(36)}`
  const note = await createNote(page, { title: 'Edit menu', content: line, folder: 'notes' })
  await openFromSidebar(page, note)
  const editor = page.locator(NOTE_EDITOR).first()
  await expect(editor).toContainText(line)

  await withOsClipboard(async () => {
    await invokeTest(app, 'e2e_clipboard_write', { text: 'before the copy' })
    await page.evaluate(() => {
      ;(
        window as unknown as { __memryActiveEditor: { focus: () => void } }
      ).__memryActiveEditor.focus()
    })
    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.selectAll' })
    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.copy' })
    await expect.poll(() => invokeTest<string | null>(app, 'e2e_clipboard_read')).toContain(line)
    await expect(editor).toContainText(line)

    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.cut' })
    await expect(editor).not.toContainText(line)

    await invokeTest(app, 'e2e_menu_activate', { id: 'edit.paste' })
    await expect(editor).toContainText(line)
  })
})

test('Linux: the menu bar is hidden after the window shows, and the first bare Alt shows it', async ({
  app,
  page
}) => {
  test.skip(process.platform !== 'linux', 'only Linux attaches the menu bar to the window')
  const shown = await pollUntil(async () => {
    const windows = await invokeTest<{ label: string; visible: boolean }[]>(app, 'e2e_windows')
    return windows.some((w) => w.label === 'main' && w.visible)
  })
  expect(shown).toBe(true)
  expect(await invokeTest<boolean | null>(app, 'e2e_menu_bar_visible')).toBe(false)
  expect(await invoke<boolean>(page, 'menu_toggle_alt')).toBe(true)
  expect(await invokeTest<boolean | null>(app, 'e2e_menu_bar_visible')).toBe(true)
  expect(await invoke<boolean>(page, 'menu_toggle_alt')).toBe(false)
  expect(await invokeTest<boolean | null>(app, 'e2e_menu_bar_visible')).toBe(false)
})

// A bare Alt reaches the frameless window as `WM_SYSCOMMAND` `SC_KEYMENU`. Left to
// `DefWindowProc`, it starts the keyboard mode of the hidden system menu, which shows nothing
// and holds the main thread, so the app's menu that the same Alt asks for waited for another key.
test('Windows: the SC_KEYMENU of a bare Alt leaves the main thread out of menu mode', async ({
  app,
  page
}) => {
  test.skip(process.platform !== 'win32', 'only Windows has the system menu keyboard mode')
  await appReady(page)
  expect(await invokeTest<boolean>(app, 'e2e_bare_alt_menu_mode')).toBe(false)
})

// Windows' Exit role posted WM_QUIT, which ended the event loop without the quit sequence that
// flushes unsaved edits, and GTK has no Quit role: the shell quits through the sequence.
test('Windows and Linux: File > Quit runs the quit sequence', async ({ app }) => {
  test.skip(process.platform === 'darwin', 'macOS quits through the Quit role')
  // The exit can beat the reply to the driver.
  await sendTest(app, 'e2e_menu_activate', { id: 'app.quit' })
  expect(await pollUntil(() => !isAlive(app.pid), { timeoutMs: 15_000, intervalMs: 50 })).toBe(true)
  const log = readMainLog(app.dirs.logDir)
  expect(log).toContain('starting graceful shutdown')
  expect(log).toContain('cleanup complete')
})

// Electron's quit role held Ctrl+Q on Linux; the page reports the key nothing took.
test('Linux: Ctrl+Q runs the quit sequence', async ({ app, page }) => {
  test.skip(process.platform !== 'linux', 'Ctrl+Q is the Linux quit key')
  await appReady(page)
  // The app can quit before the driver hears back from the key press.
  await page.keyboard.press('Control+q').catch(() => undefined)
  expect(await pollUntil(() => !isAlive(app.pid), { timeoutMs: 15_000, intervalMs: 50 })).toBe(true)
  const log = readMainLog(app.dirs.logDir)
  expect(log).toContain('starting graceful shutdown')
  expect(log).toContain('cleanup complete')
})
