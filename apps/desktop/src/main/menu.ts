import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  shell,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import {
  COMMANDS,
  resolvePlatformBinding,
  type MenuAcceleratorCommandId,
  type MenuCommandId
} from '@memry/contracts/commands'
import { COMMUNITY_LINKS } from '@memry/contracts/community-links'
import { AppChannels } from '@memry/contracts/ipc-channels'
import type { ShortcutBinding } from '@memry/contracts/settings-schemas'
import type { I18nInstance } from '@memry/i18n/main'
import { sendAppNavigationDirection } from './app-navigation-command'
import { createLogger, getLogDir } from './lib/logger'

const DOCS_URL = 'https://docs.memrynote.com'

const logger = createLogger('Menu')

async function showLogs(): Promise<void> {
  const dir = getLogDir()
  // openPath resolves with an error message instead of rejecting.
  const error = await shell.openPath(dir)
  if (error) logger.warn('Opening the log folder failed', { dir, error })
}

interface EditableContextMenuParams {
  isEditable?: boolean
  misspelledWord?: string
  dictionarySuggestions?: string[]
  editFlags?: {
    canUndo?: boolean
    canRedo?: boolean
    canCut?: boolean
    canCopy?: boolean
    canPaste?: boolean
    canSelectAll?: boolean
  }
}

/**
 * Menu items stay clickable while no window reports focus (macOS app menu
 * without a focused window, Linux focus-follows-mouse). Fall back to the app
 * window only when it is unambiguous: exactly one visible live window.
 * Hidden helper windows (PDF export, unopened quick capture) never qualify,
 * and with several visible windows we drop the command rather than guess.
 */
function resolveMenuTargetWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.webContents.isDestroyed()) return focused

  const visible = BrowserWindow.getAllWindows().filter(
    (candidate) => candidate.isVisible() && !candidate.webContents.isDestroyed()
  )
  return visible.length === 1 ? visible[0] : null
}

function sendNavigationToFocusedWindow(direction: 'back' | 'forward'): void {
  const window = resolveMenuTargetWindow()
  if (!window) return

  sendAppNavigationDirection(window.webContents, direction)
}

/** Send a menu command to the target window's renderer (`useMenuBridge` runs it as a command). */
function sendMenuCommand(command: MenuCommandId): void {
  const window = resolveMenuTargetWindow()
  if (!window) return

  window.webContents.send(AppChannels.events.MENU_COMMAND, { command })
}

const ACCELERATOR_KEYS: Record<string, string> = {
  '+': 'Plus',
  ' ': 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right'
}

const NAMED_ACCELERATOR_KEY =
  /^(Plus|Space|Tab|Enter|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|F([1-9]|1\d|2[0-4]))$/

/**
 * Electron accelerator for a Settings → Shortcuts binding. `meta` is the
 * platform command key (CmdOrCtrl); `ctrl` is the literal Control key, which
 * off macOS is the same key, so it is not listed twice.
 */
export function bindingToAccelerator(binding: ShortcutBinding): string | null {
  const key = ACCELERATOR_KEYS[binding.key] ?? binding.key
  if (!/^[\x21-\x7e]$/.test(key) && !NAMED_ACCELERATOR_KEY.test(key)) return null
  const { meta, ctrl, alt, shift } = binding.modifiers
  const parts: string[] = []
  if (meta) parts.push('CmdOrCtrl')
  if (ctrl && (process.platform === 'darwin' || !meta)) parts.push('Control')
  if (alt) parts.push('Alt')
  if (shift) parts.push('Shift')
  parts.push(key.length === 1 ? key.toUpperCase() : key)
  return parts.join('+')
}

/**
 * Rebinds from Settings → Shortcuts, keyed by command id (`tabs.closeTab`).
 * The menu mirrors them because on macOS a menu accelerator is a live key
 * equivalent even with `registerAccelerator: false` (that flag is Windows/Linux
 * only): a stale ⌘W here would keep closing tabs after the user rebinds it.
 */
export type ShortcutOverrides = Record<string, ShortcutBinding>

// Bridge item: a click that dispatches a command to the renderer. When an
// accelerator is given it is display-only (registerAccelerator: false) — the
// renderer/editor owns the shortcut, so registering it here would swallow the
// keydown in the main process on Windows/Linux before the editor sees it.
const cmd = (
  command: MenuCommandId,
  label: string,
  accelerator?: string
): MenuItemConstructorOptions => ({
  id: command,
  label,
  ...(accelerator ? { accelerator, registerAccelerator: false } : {}),
  click: () => sendMenuCommand(command)
})

export function buildAppMenu(i18n: I18nInstance, overrides: ShortcutOverrides = {}): Menu {
  const t = i18n.getFixedT(null, 'menu')
  const isMac = process.platform === 'darwin'
  // Only a command flagged `menuAccelerator` shows its binding here: the default
  // from `COMMANDS`, or the user's rebind. A rebind the menu cannot express drops
  // the accelerator rather than keep the default live. Commands the renderer
  // yields to rich text (⌘B) are never flagged, because a macOS accelerator is a
  // live key equivalent and would take the key from the editor.
  const shortcut = (id: MenuAcceleratorCommandId): string | undefined => {
    const binding = overrides[id] ?? resolvePlatformBinding(COMMANDS[id].keyboard.default, isMac)
    return bindingToAccelerator(binding) ?? undefined
  }

  // Never derive user-facing names from app.name: it resolves to the package
  // name (@memry/desktop) in production and must stay that way — the default
  // userData path is derived from it, so renaming it would strand user data.
  const aboutItem: MenuItemConstructorOptions =
    process.platform === 'win32'
      ? {
          label: t('help.about'),
          click: () =>
            void dialog.showMessageBox({
              type: 'info',
              title: t('help.about'),
              message: 'MemryNote',
              detail: t('help.aboutVersion', { version: app.getVersion() })
            })
        }
      : { role: 'about', label: t('help.about') }

  // Lives in the app menu on macOS and in Help elsewhere, next to About in both —
  // the platform-native home for it. The renderer runs the check so the result
  // reuses the in-app toast/prompt surfaces instead of a native dialog.
  const checkForUpdatesItem = cmd('app.checkForUpdates', t('app.checkForUpdates'))

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: 'MemryNote',
            submenu: [
              { role: 'about' as const, label: t('help.about') },
              checkForUpdatesItem,
              { type: 'separator' as const },
              cmd('nav.settings', t('app.preferences')),
              { type: 'separator' as const },
              { role: 'services' as const, label: t('app.services') },
              { type: 'separator' as const },
              // Same app.name trap as About: the hide role's default label is
              // `Hide ${app.name}`, which reads "Hide @memry/desktop" in production.
              { role: 'hide' as const, label: t('app.hide') },
              { role: 'hideOthers' as const, label: t('app.hideOthers') },
              { role: 'unhide' as const, label: t('app.unhide') },
              { type: 'separator' as const },
              { label: t('app.quit'), role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: t('file.label'),
      submenu: [
        cmd('nav.newNote', t('file.newNote')),
        {
          label: t('navigation.back'),
          accelerator: shortcut('tabs.navBack'),
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: () => sendNavigationToFocusedWindow('back')
        },
        {
          label: t('navigation.forward'),
          accelerator: shortcut('tabs.navForward'),
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: () => sendNavigationToFocusedWindow('forward')
        },
        cmd('nav.search', t('file.openQuickly')),
        cmd('nav.commands', t('file.commandPalette')),
        { type: 'separator' },
        cmd('note.exportPdf', t('file.exportPdf')),
        { type: 'separator' },
        cmd('tabs.closeTab', t('file.closeTab'), shortcut('tabs.closeTab')),
        // Not role 'close': a role defaults its accelerator to CmdOrCtrl+W, and
        // registerAccelerator only suppresses that on Windows/Linux — so on macOS
        // the role owned ⌘W and closed the window instead of the active tab. The
        // renderer decides (tab close, or window close once only Home is left) and
        // closes through the IPC path that flushes pending work first.
        cmd('app.closeWindow', t('file.close')),
        // Windows names this command "Exit", every other platform "Quit" — the
        // role default did the same split, so the label keeps both wordings.
        ...(isMac
          ? []
          : [
              { type: 'separator' as const },
              // macOS keeps Preferences in the app menu; elsewhere it lives in File.
              cmd('nav.settings', t('app.preferences')),
              { type: 'separator' as const },
              {
                label: process.platform === 'win32' ? t('app.exit') : t('app.quit'),
                role: 'quit' as const
              }
            ])
      ]
    },
    {
      label: t('edit.label'),
      submenu: [
        // Not role 'undo'/'redo': the role drives Chromium's native undo stack,
        // which is empty in the BlockNote editor (Yjs owns history), and on
        // Windows/Linux the role's registered accelerator swallows Ctrl+Z in the
        // main process before the editor keymap ever sees it. The cmd() bridge
        // shows the shortcut without registering it. Windows redo follows the
        // platform's Ctrl+Y convention like the role did.
        cmd('editor.undo', t('edit.undo'), 'CmdOrCtrl+Z'),
        cmd(
          'editor.redo',
          t('edit.redo'),
          process.platform === 'win32' ? 'Control+Y' : 'CmdOrCtrl+Shift+Z'
        ),
        { type: 'separator' },
        { label: t('edit.cut'), role: 'cut' },
        { label: t('edit.copy'), role: 'copy' },
        { label: t('edit.paste'), role: 'paste' },
        { label: t('edit.pasteAndMatchStyle'), role: 'pasteAndMatchStyle' },
        { label: t('edit.delete'), role: 'delete' },
        { label: t('edit.selectAll'), role: 'selectAll', accelerator: 'CmdOrCtrl+A' },
        { type: 'separator' },
        cmd('note.find', t('edit.find')),
        ...(isMac
          ? [
              { type: 'separator' as const },
              {
                label: t('edit.speech'),
                submenu: [
                  { role: 'startSpeaking' as const, label: t('edit.startSpeaking') },
                  { role: 'stopSpeaking' as const, label: t('edit.stopSpeaking') }
                ]
              }
            ]
          : [])
      ]
    },
    {
      label: t('insert.label'),
      submenu: [
        cmd('editor.insertCodeBlock', t('insert.codeBlock')),
        cmd('editor.insertTable', t('insert.table')),
        { type: 'separator' },
        cmd('editor.insertBulletList', t('insert.bulletList')),
        cmd('editor.insertNumberedList', t('insert.numberedList')),
        cmd('editor.insertTaskList', t('insert.taskList')),
        { type: 'separator' },
        cmd('editor.insertAttachment', t('insert.attachment'))
      ]
    },
    {
      label: t('format.label'),
      submenu: [
        cmd('editor.heading1', t('format.heading1')),
        cmd('editor.heading2', t('format.heading2')),
        cmd('editor.heading3', t('format.heading3')),
        cmd('editor.heading4', t('format.heading4')),
        cmd('editor.heading5', t('format.heading5')),
        cmd('editor.heading6', t('format.heading6')),
        cmd('editor.body', t('format.body')),
        { type: 'separator' },
        cmd('editor.bold', t('format.bold')),
        cmd('editor.italic', t('format.italic')),
        cmd('editor.code', t('format.code')),
        cmd('editor.highlight', t('format.highlight')),
        cmd('editor.strikethrough', t('format.strikethrough'))
      ]
    },
    {
      label: t('view.label'),
      submenu: [
        { label: t('view.reload'), role: 'reload' },
        { label: t('view.toggleDevTools'), role: 'toggleDevTools' },
        { type: 'separator' },
        // Not the resetZoom/zoomIn/zoomOut roles: those drive Chromium's own
        // zoom, which nothing persists, so the level was lost on every restart.
        // The renderer owns these keystrokes (see use-app-zoom), so the
        // accelerators here are labels only, like every other cmd() item.
        cmd('view.actualSize', t('view.actualSize'), shortcut('view.actualSize')),
        cmd('view.zoomIn', t('view.zoomIn'), shortcut('view.zoomIn')),
        cmd('view.zoomOut', t('view.zoomOut'), shortcut('view.zoomOut')),
        { type: 'separator' },
        { label: t('view.toggleFullscreen'), role: 'togglefullscreen' },
        { type: 'separator' },
        cmd('view.toggleSidebar', t('view.toggleSidebar')),
        cmd('view.toggleDayPanel', t('view.toggleDayPanel'), shortcut('view.toggleDayPanel')),
        { type: 'separator' },
        {
          label: t('view.theme'),
          submenu: [
            cmd('view.themeLight', t('view.themeLight')),
            cmd('view.themeDark', t('view.themeDark')),
            cmd('view.themeWhite', t('view.themeWhite')),
            cmd('view.themeSystem', t('view.themeSystem'))
          ]
        }
      ]
    },
    {
      role: 'windowMenu',
      label: t('window.label'),
      // The role's own children (Minimize / Zoom / Bring All to Front / Close)
      // carry Electron's English labels, so they are spelled out here instead:
      // same items, same roles, same platform split as the role default.
      submenu: [
        { role: 'minimize' as const, label: t('window.minimize') },
        { role: 'zoom' as const, label: t('window.zoom') },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const, label: t('window.front') }]
          : [{ role: 'close' as const, label: t('window.close') }])
      ]
    },
    {
      role: 'help',
      label: t('help.label'),
      submenu: [
        ...(isMac ? [] : [aboutItem, checkForUpdatesItem, { type: 'separator' as const }]),
        // F1 registers as a real accelerator (default registerAccelerator: true):
        // the action lives here in the main process, so unlike the renderer-owned
        // cmd() items there is no editor keydown to swallow. Opening the docs is
        // always safe, and the menu now surfaces F1 for discoverability.
        {
          label: t('help.documentation'),
          accelerator: 'F1',
          click: () => void shell.openExternal(DOCS_URL)
        },
        cmd('view.shortcuts', t('help.shortcuts')),
        { label: t('help.showLogs'), click: () => void showLogs() },
        { type: 'separator' as const },
        {
          label: t('help.joinDiscord'),
          click: () => void shell.openExternal(COMMUNITY_LINKS.discord)
        },
        { label: t('help.followOnX'), click: () => void shell.openExternal(COMMUNITY_LINKS.x) },
        {
          label: t('help.redditCommunity'),
          click: () => void shell.openExternal(COMMUNITY_LINKS.reddit)
        }
      ]
    }
  ]

  return Menu.buildFromTemplate(template)
}

export function buildEditableTextContextMenu(
  i18n: I18nInstance,
  params: EditableContextMenuParams,
  webContents: WebContents
): Menu | null {
  if (!params.isEditable) return null

  const t = i18n.getFixedT(null, 'menu')
  const flags = params.editFlags ?? {}
  const misspelledWord = params.misspelledWord
  const suggestions = params.dictionarySuggestions ?? []
  const spelling: MenuItemConstructorOptions[] = misspelledWord
    ? [
        ...(suggestions.length > 0
          ? suggestions.map((suggestion) => ({
              label: suggestion,
              click: () => webContents.replaceMisspelling(suggestion)
            }))
          : [{ label: t('edit.noSuggestions'), enabled: false }]),
        { type: 'separator' },
        {
          label: t('edit.addToDictionary'),
          click: () => webContents.session.addWordToSpellCheckerDictionary(misspelledWord)
        },
        { type: 'separator' }
      ]
    : []
  const template: MenuItemConstructorOptions[] = [
    ...spelling,
    { label: t('edit.undo'), role: 'undo', enabled: Boolean(flags.canUndo) },
    { label: t('edit.redo'), role: 'redo', enabled: Boolean(flags.canRedo) },
    { type: 'separator' },
    { label: t('edit.cut'), role: 'cut', enabled: Boolean(flags.canCut) },
    { label: t('edit.copy'), role: 'copy', enabled: Boolean(flags.canCopy) },
    { label: t('edit.paste'), role: 'paste', enabled: Boolean(flags.canPaste) },
    { type: 'separator' },
    {
      label: t('edit.selectAll'),
      role: 'selectAll',
      accelerator: 'CmdOrCtrl+A',
      enabled: Boolean(flags.canSelectAll)
    }
  ]

  return Menu.buildFromTemplate(template)
}
