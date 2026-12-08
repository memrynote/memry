import { commands } from '../../../generated/bindings'
import { readBinary } from '../lib/ipc-binary'
import { createLogger } from '../lib/logger'
import { windowApi } from './window-service'

const log = createLogger('QuickCaptureService')

function report(command: string): (error: unknown) => void {
  return (error) => log.warn(`${command} failed`, error)
}

/**
 * The quick capture window's shell calls over their Rust commands, under the names Electron's
 * `window.api.quickCapture` gave them.
 */
export const quickCaptureService = {
  /** Closes the quick capture window: `window_close` acts on the calling window. */
  close: windowApi.windowClose,
  /** The clipboard text, `""` when it holds none. */
  getClipboard: (): Promise<string> => commands.shellClipboardReadText(),
  /**
   * The clipboard image as a PNG, `null` when it holds none. Read by the shell, as WKWebView
   * refuses the page's `navigator.clipboard.read()` without a user gesture (#7250).
   */
  readClipboardImage: async (): Promise<Blob | null> => {
    const png = await readBinary('clipboard_read_image')
    // `slice` copies onto a plain ArrayBuffer, which `BlobPart` requires.
    return png.byteLength > 0 ? new Blob([png.slice()], { type: 'image/png' }) : null
  },
  /** Fits the window to the card's measured height; the shell clamps it to 120 to 400. */
  resize: (height: number): void => {
    commands.quickCaptureResize(height).catch(report('quick_capture_resize'))
  },
  /** Brings the main window forward on a settings section (`general` by default) and closes this one. */
  openSettings: (section?: string): void => {
    commands.quickCaptureOpenSettings(section ?? null).catch(report('quick_capture_open_settings'))
  }
}
