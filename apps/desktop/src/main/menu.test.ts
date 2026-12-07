import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow } from 'electron'
import {
  COMMANDS,
  type CommandId,
  type CommandMeta,
  type MenuCommandId
} from '@memry/contracts/commands'
import { AppChannels } from '@memry/contracts/ipc-channels'
import { createMainI18n } from '@memry/i18n/main'
import { dirname } from 'node:path'
import { log } from './lib/logger'

const { buildFromTemplate, openExternal, openPath } = vi.hoisted(() => ({
  buildFromTemplate: vi.fn((template: unknown) => ({ template })),
  openExternal: vi.fn(),
  openPath: vi.fn(async (_path: string) => '')
}))

vi.mock('electron', () => ({
  app: { name: 'MemryNote' },
  BrowserWindow: { getFocusedWindow: vi.fn(), getAllWindows: vi.fn(() => []) },
  Menu: { buildFromTemplate },
  shell: { openExternal, openPath }
}))

import { bindingToAccelerator, buildAppMenu, buildEditableTextContextMenu } from './menu'

interface TemplateItem {
  label?: string
  role?: string
  type?: string
  enabled?: boolean
  accelerator?: string
  registerAccelerator?: boolean
  id?: string
  click?: () => void
  submenu?: TemplateItem[]
}

function createWebContents() {
  return {
    replaceMisspelling: vi.fn(),
    session: { addWordToSpellCheckerDictionary: vi.fn() }
  } as unknown as Electron.WebContents & {
    replaceMisspelling: ReturnType<typeof vi.fn>
    session: { addWordToSpellCheckerDictionary: ReturnType<typeof vi.fn> }
  }
}

/** Find an item by label in the most recently built template. */
function findMenuItem(label: string): TemplateItem | undefined {
  const template = buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[]
  return template.flatMap((item) => item.submenu ?? []).find((item) => item.label === label)
}

describe('buildAppMenu', () => {
  beforeEach(() => {
    buildFromTemplate.mockClear()
    openExternal.mockClear()
    openPath.mockClear()
    vi.mocked(BrowserWindow.getFocusedWindow).mockReset().mockReturnValue(null)
    vi.mocked(BrowserWindow.getAllWindows).mockReset().mockReturnValue([])
  })

  it('labels every current native menu item from menu.json', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    const template = buildFromTemplate.mock.calls[0][0] as Array<{
      label?: string
      submenu?: Array<{ label?: string; role?: string }>
    }>

    expect(template.map((item) => item.label)).toContain('File')
    expect(template.map((item) => item.label)).toContain('Edit')
    expect(template.map((item) => item.label)).toContain('View')
    // Regression: the About item must carry an explicit label — the role
    // default would render "About @memry/desktop" from app.name.
    expect(template.flatMap((item) => item.submenu ?? []).map((item) => item.label)).toContain(
      'About MemryNote'
    )
    expect(template.flatMap((item) => item.submenu ?? []).map((item) => item.label)).toEqual(
      expect.arrayContaining([
        'New Note',
        'Back',
        'Forward',
        'Close Window',
        'Undo',
        'Redo',
        'Cut',
        'Copy',
        'Paste',
        'Select All',
        'Reload',
        'Toggle Developer Tools',
        'Toggle Full Screen'
      ])
    )
  })

  it('registers hidden browser navigation menu accelerators', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    const template = buildFromTemplate.mock.calls[0][0] as Array<{
      submenu?: Array<{ label?: string; accelerator?: string; visible?: boolean }>
    }>
    const items = template.flatMap((item) => item.submenu ?? [])

    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          visible: false
        }),
        expect.objectContaining({
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          visible: false
        })
      ])
    )
  })

  it('mirrors shortcut rebinds so a rebound chord stops firing the menu item', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n, {
      'tabs.closeTab': { key: 'e', modifiers: { meta: true, alt: true } },
      'tabs.navBack': { key: 'ArrowLeft', modifiers: { meta: true, alt: true } },
      'view.zoomIn': { key: '=', modifiers: { meta: true, shift: true } },
      'view.actualSize': { key: '9', modifiers: { meta: true } }
    })

    expect(findMenuItem('Close Tab')).toMatchObject({ accelerator: 'CmdOrCtrl+Alt+E' })
    expect(findMenuItem('Back')).toMatchObject({ accelerator: 'CmdOrCtrl+Alt+Left' })
    expect(findMenuItem('Zoom In')).toMatchObject({ accelerator: 'CmdOrCtrl+Shift+=' })
    expect(findMenuItem('Actual Size')).toMatchObject({ accelerator: 'CmdOrCtrl+9' })
    // Untouched items keep their defaults.
    expect(findMenuItem('Forward')).toMatchObject({ accelerator: 'CmdOrCtrl+]' })
    expect(findMenuItem('Zoom Out')).toMatchObject({ accelerator: 'CmdOrCtrl+-' })
  })

  it('drops the accelerator of a rebind Electron cannot express instead of keeping the default', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n, { 'tabs.closeTab': { key: '∑', modifiers: { meta: true } } })

    expect(findMenuItem('Close Tab')?.accelerator).toBeUndefined()
  })

  it('opens the online docs from Help → Documentation via F1', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    const docs = findMenuItem('Documentation')
    // The action lives in the main process (shell.openExternal), so unlike the
    // renderer-owned cmd() items this accelerator registers and fires F1 directly.
    expect(docs).toMatchObject({ accelerator: 'F1' })

    docs?.click?.()
    expect(openExternal).toHaveBeenCalledWith('https://docs.memrynote.com')
  })

  it('opens the folder the log files are written to from Help → Show Logs', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)
    findMenuItem('Show Logs')?.click?.()

    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath).toHaveBeenCalledWith(dirname(log.transports.file.getFile().path))
  })

  it('opens the community channels from the Help menu', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    findMenuItem('Join Discord')?.click?.()
    findMenuItem('Follow on X')?.click?.()
    findMenuItem('Reddit community')?.click?.()
    expect(openExternal.mock.calls.map((call) => call[0])).toEqual([
      'https://discord.gg/ZrBv4kZeqk',
      'https://x.com/memrynote',
      'https://www.reddit.com/r/MemryNote/'
    ])
  })

  it('offers Check for Updates… on every platform and routes it to the renderer', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const send = vi.fn()
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue({
      webContents: { isDestroyed: () => false, send }
    } as unknown as Electron.BrowserWindow)

    buildAppMenu(i18n)

    // macOS puts it in the app menu, Windows/Linux in Help — either way it sits
    // in the built template and dispatches the same renderer command.
    const item = findMenuItem('Check for Updates…')
    expect(item).toMatchObject({ id: 'app.checkForUpdates' })

    item?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, {
      command: 'app.checkForUpdates'
    })
  })

  it('routes Edit undo/redo through the renderer instead of native roles', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const send = vi.fn()
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue({
      webContents: { isDestroyed: () => false, send }
    } as unknown as Electron.BrowserWindow)

    buildAppMenu(i18n)

    const template = buildFromTemplate.mock.calls[0][0] as Array<{
      submenu?: Array<{
        label?: string
        role?: string
        accelerator?: string
        registerAccelerator?: boolean
        click?: () => void
      }>
    }>
    const items = template.flatMap((item) => item.submenu ?? [])
    const undoItem = items.find((item) => item.label === 'Undo')
    const redoItem = items.find((item) => item.label === 'Redo')

    // Regression: role 'undo'/'redo' drives Chromium's native undo stack, which
    // is empty in the BlockNote editor (Yjs owns history). On Windows/Linux the
    // role's registered accelerator also swallowed Ctrl+Z before the renderer
    // ever saw it, so undo was dead in the editor entirely.
    expect(undoItem).toMatchObject({
      id: 'editor.undo',
      accelerator: 'CmdOrCtrl+Z',
      registerAccelerator: false
    })
    expect(undoItem?.role).toBeUndefined()
    expect(redoItem).toMatchObject({
      id: 'editor.redo',
      accelerator: process.platform === 'win32' ? 'Control+Y' : 'CmdOrCtrl+Shift+Z',
      registerAccelerator: false
    })
    expect(redoItem?.role).toBeUndefined()

    undoItem?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, { command: 'editor.undo' })
    redoItem?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, { command: 'editor.redo' })
  })

  it('gives ⌘W to Close Tab and routes Close Window through the renderer', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const send = vi.fn()
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue({
      webContents: { isDestroyed: () => false, send }
    } as unknown as Electron.BrowserWindow)

    buildAppMenu(i18n)

    const closeTab = findMenuItem('Close Tab')
    const closeWindow = findMenuItem('Close Window')

    expect(closeTab).toMatchObject({
      id: 'tabs.closeTab',
      accelerator: 'CmdOrCtrl+W',
      registerAccelerator: false
    })

    // Regression: role 'close' defaults its accelerator to CmdOrCtrl+W, and
    // registerAccelerator is Linux/Windows-only — so on macOS the role stole ⌘W
    // from the tab system and closed the whole window instead of the tab.
    expect(closeWindow?.role).toBeUndefined()
    expect(closeWindow?.accelerator).toBeUndefined()

    closeTab?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, { command: 'tabs.closeTab' })
    closeWindow?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, {
      command: 'app.closeWindow'
    })
  })

  it('routes the zoom items through the renderer with display-only accelerators', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const send = vi.fn()
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue({
      webContents: { isDestroyed: () => false, send }
    } as unknown as Electron.BrowserWindow)

    buildAppMenu(i18n)

    // Regression: role 'resetZoom'/'zoomIn'/'zoomOut' drive Chromium's own zoom,
    // which nothing persists, so the level was lost on every restart. The
    // accelerators stay as labels — use-app-zoom binds the keystrokes in the
    // renderer, so registering them here would be a second owner.
    expect(findMenuItem('Actual Size')).toMatchObject({
      id: 'view.actualSize',
      accelerator: 'CmdOrCtrl+0',
      registerAccelerator: false
    })
    expect(findMenuItem('Actual Size')?.role).toBeUndefined()
    expect(findMenuItem('Zoom In')).toMatchObject({
      id: 'view.zoomIn',
      accelerator: 'CmdOrCtrl+=',
      registerAccelerator: false
    })
    expect(findMenuItem('Zoom Out')).toMatchObject({
      id: 'view.zoomOut',
      accelerator: 'CmdOrCtrl+-',
      registerAccelerator: false
    })

    findMenuItem('Actual Size')?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, {
      command: 'view.actualSize'
    })
    findMenuItem('Zoom Out')?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, { command: 'view.zoomOut' })
    findMenuItem('Zoom In')?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, { command: 'view.zoomIn' })
  })

  it('gives Zoom In no hidden sibling: the renderer handles the unshifted ⌘=', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[]
    const zoomItems = template
      .flatMap((item) => item.submenu ?? [])
      .filter((item) => item.id?.startsWith('view.zoom') || item.id === 'view.actualSize')

    expect(zoomItems.map((item) => item.id)).toEqual([
      'view.actualSize',
      'view.zoomIn',
      'view.zoomOut'
    ])
  })

  it('falls back to the sole visible window when no window reports focus', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const send = vi.fn()
    const makeWindow = (visible: boolean, sendFn = vi.fn()) =>
      ({
        isVisible: () => visible,
        webContents: { isDestroyed: () => false, send: sendFn }
      }) as unknown as Electron.BrowserWindow
    // Hidden helper windows (PDF export, unopened quick capture) never qualify.
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      makeWindow(false),
      makeWindow(true, send)
    ])

    buildAppMenu(i18n)

    const undoItem = findMenuItem('Undo')

    // Menu items are clickable while no window has focus (macOS app menu,
    // Linux focus-follows-mouse); the command must not be dropped.
    undoItem?.click?.()
    expect(send).toHaveBeenCalledWith(AppChannels.events.MENU_COMMAND, { command: 'editor.undo' })
  })

  it('drops the command when several visible windows could be the target', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const sendA = vi.fn()
    const sendB = vi.fn()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      { isVisible: () => true, webContents: { isDestroyed: () => false, send: sendA } },
      { isVisible: () => true, webContents: { isDestroyed: () => false, send: sendB } }
    ] as unknown as Electron.BrowserWindow[])

    buildAppMenu(i18n)

    // Ambiguous target: guessing could undo/close a tab in a window the user
    // isn't looking at, so the command is dropped like before the fallback.
    findMenuItem('Undo')?.click?.()
    expect(sendA).not.toHaveBeenCalled()
    expect(sendB).not.toHaveBeenCalled()
  })

  it('registers native text editing roles and accelerators', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    const template = buildFromTemplate.mock.calls[0][0] as Array<{
      label?: string
      submenu?: Array<{ label?: string; accelerator?: string; role?: string }>
    }>
    const items = template.flatMap((item) => item.submenu ?? [])

    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Cut', role: 'cut' }),
        expect.objectContaining({ label: 'Copy', role: 'copy' }),
        expect.objectContaining({ label: 'Paste', role: 'paste' }),
        expect.objectContaining({
          label: 'Select All',
          role: 'selectAll',
          accelerator: 'CmdOrCtrl+A'
        })
      ])
    )
  })

  it('labels the role items that would otherwise render Electron defaults', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildAppMenu(i18n)

    // Regression: a role without a label renders Electron's own English string
    // ("Actual Size", "Minimize", …) right next to translated siblings. The role
    // stays — it provides the behaviour — and the label only names it.
    expect(findMenuItem('Paste and Match Style')).toMatchObject({ role: 'pasteAndMatchStyle' })
    expect(findMenuItem('Delete')).toMatchObject({ role: 'delete' })

    // macOS app menu only. Same app.name trap as About: the hide role's default
    // label is `Hide ${app.name}`, which reads "Hide @memry/desktop" in production.
    if (process.platform === 'darwin') {
      // oxlint-disable-next-line vitest/no-conditional-expect -- platform-specific behavior: the contract differs per OS, so only the running OS's branch can be asserted
      expect(findMenuItem('Hide MemryNote')).toMatchObject({ role: 'hide' })
    }

    // The windowMenu role's children are Electron defaults too, so the submenu is
    // spelled out with labelled items while the role itself is left intact.
    const template = buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[]
    expect(template.find((item) => item.label === 'Window')).toMatchObject({ role: 'windowMenu' })
    expect(findMenuItem('Minimize')).toMatchObject({ role: 'minimize' })
    expect(findMenuItem('Zoom')).toMatchObject({ role: 'zoom' })
  })

  it('builds a native editable context menu from edit flags', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    const menu = buildEditableTextContextMenu(
      i18n,
      {
        isEditable: true,
        editFlags: {
          canUndo: false,
          canRedo: true,
          canCut: false,
          canCopy: true,
          canPaste: true,
          canSelectAll: true
        }
      },
      createWebContents()
    )

    expect(menu).toEqual({ template: buildFromTemplate.mock.calls[0][0] })
    expect(buildFromTemplate.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Undo', role: 'undo', enabled: false }),
        expect.objectContaining({ label: 'Redo', role: 'redo', enabled: true }),
        expect.objectContaining({ label: 'Cut', role: 'cut', enabled: false }),
        expect.objectContaining({ label: 'Copy', role: 'copy', enabled: true }),
        expect.objectContaining({ label: 'Paste', role: 'paste', enabled: true }),
        expect.objectContaining({
          label: 'Select All',
          role: 'selectAll',
          accelerator: 'CmdOrCtrl+A',
          enabled: true
        })
      ])
    )
  })

  it('does not build a text context menu for non-editable targets', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    const menu = buildEditableTextContextMenu(i18n, { isEditable: false }, createWebContents())

    expect(menu).toBeNull()
    expect(buildFromTemplate).not.toHaveBeenCalled()
  })

  it('offers spelling suggestions above the edit items and applies the picked one', async () => {
    const i18n = await createMainI18n({ locale: 'en' })
    const webContents = createWebContents()

    buildEditableTextContextMenu(
      i18n,
      {
        isEditable: true,
        misspelledWord: 'recieve',
        dictionarySuggestions: ['receive', 'reprieve'],
        editFlags: { canPaste: true }
      },
      webContents
    )

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[]
    expect(template.slice(0, 5)).toEqual([
      expect.objectContaining({ label: 'receive' }),
      expect.objectContaining({ label: 'reprieve' }),
      { type: 'separator' },
      expect.objectContaining({ label: 'Add to Dictionary' }),
      { type: 'separator' }
    ])
    expect(template[5]).toMatchObject({ label: 'Undo', role: 'undo' })

    template[1].click?.()
    expect(webContents.replaceMisspelling).toHaveBeenCalledWith('reprieve')

    template[3].click?.()
    expect(webContents.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith('recieve')
  })

  it('shows a disabled placeholder when the dictionary has no suggestions', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildEditableTextContextMenu(
      i18n,
      { isEditable: true, misspelledWord: 'qwertyu', dictionarySuggestions: [], editFlags: {} },
      createWebContents()
    )

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[]
    expect(template.slice(0, 4)).toEqual([
      { label: 'No Suggestions', enabled: false },
      { type: 'separator' },
      expect.objectContaining({ label: 'Add to Dictionary' }),
      { type: 'separator' }
    ])
  })

  it('leaves the context menu untouched when the word is spelled correctly', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    buildEditableTextContextMenu(
      i18n,
      { isEditable: true, misspelledWord: '', dictionarySuggestions: [], editFlags: {} },
      createWebContents()
    )

    const template = buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[]
    expect(template[0]).toMatchObject({ label: 'Undo', role: 'undo' })
    expect(template.map((item) => item.label)).not.toContain('Add to Dictionary')
  })
})

/** Every item of the built template, submenus flattened. */
function flattenTemplate(items: TemplateItem[]): TemplateItem[] {
  return items.flatMap((item) => [item, ...flattenTemplate(item.submenu ?? [])])
}

describe('menu and COMMANDS agree', () => {
  const menuIds = Object.keys(COMMANDS).filter(
    (id): id is MenuCommandId => 'menu' in COMMANDS[id as CommandId]
  )

  async function builtItems(): Promise<TemplateItem[]> {
    buildFromTemplate.mockClear()
    buildAppMenu(await createMainI18n({ locale: 'en' }))
    return flattenTemplate(buildFromTemplate.mock.calls.at(-1)?.[0] as TemplateItem[])
  }

  it('lists every command flagged for the menu, once, as an item with its id', async () => {
    const ids = (await builtItems()).flatMap((item) => (item.id ? [item.id] : []))

    for (const id of menuIds)
      expect(
        ids.filter((seen) => seen === id),
        id
      ).toHaveLength(1)
  })

  it('names only commands in the menu table', async () => {
    const ids = (await builtItems()).flatMap((item) => (item.id ? [item.id] : []))

    for (const id of ids) expect(menuIds, id).toContain(id)
  })

  it('never gives a command the renderer yields to rich text an accelerator', async () => {
    const items = await builtItems()

    for (const item of items) {
      const keyboard = item.id
        ? (COMMANDS[item.id as CommandId] as CommandMeta).keyboard
        : undefined
      if (keyboard?.owner === 'app' && keyboard.richText === 'yield') {
        // oxlint-disable-next-line vitest/no-conditional-expect -- platform-specific behavior: the contract differs per OS, so only the running OS's branch can be asserted
        expect(item.accelerator, item.id).toBeUndefined()
      }
    }
  })

  it('shows an accelerator only for commands flagged menuAccelerator, or native edit keys', async () => {
    const nativeEditKeys = new Set<string>(['editor.undo', 'editor.redo'])

    for (const item of await builtItems()) {
      if (!item.id || !item.accelerator) continue
      const keyboard = (COMMANDS[item.id as CommandId] as CommandMeta).keyboard
      const flagged = keyboard?.owner === 'app' && keyboard.menuAccelerator === true
      expect(flagged || nativeEditKeys.has(item.id), item.id).toBe(true)
    }
  })

  it('can label every menu command from a namespace the renderer loads too', async () => {
    const i18n = await createMainI18n({ locale: 'en' })

    for (const id of menuIds) {
      const meta: CommandMeta = COMMANDS[id]
      const key =
        'keyboard' in meta
          ? `settings:shortcuts.entries.${meta.i18nKey}.label`
          : `menu:${meta.i18nKey}`
      expect(i18n.exists(key), `${id} -> ${key}`).toBe(true)
    }
  })
})

describe('bindingToAccelerator', () => {
  it('maps the command key, named keys and Plus', () => {
    expect(bindingToAccelerator({ key: 'w', modifiers: { meta: true } })).toBe('CmdOrCtrl+W')
    expect(bindingToAccelerator({ key: '+', modifiers: { meta: true, shift: true } })).toBe(
      'CmdOrCtrl+Shift+Plus'
    )
    expect(bindingToAccelerator({ key: 'ArrowRight', modifiers: { meta: true, alt: true } })).toBe(
      'CmdOrCtrl+Alt+Right'
    )
    expect(bindingToAccelerator({ key: 'Tab', modifiers: { ctrl: true } })).toBe('Control+Tab')
  })

  it('rejects keys an accelerator cannot name', () => {
    expect(bindingToAccelerator({ key: '∑', modifiers: { meta: true } })).toBeNull()
    expect(bindingToAccelerator({ key: 'Dead', modifiers: { meta: true } })).toBeNull()
  })
})
