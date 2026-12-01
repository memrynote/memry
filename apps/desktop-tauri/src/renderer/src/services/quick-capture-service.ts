import { commands } from '../../../generated/bindings'
import { windowApi } from './window-service'

/**
 * The quick capture window's shell calls over their Rust commands, under the names Electron's
 * `window.api.quickCapture` gave them.
 */
export const quickCaptureService = {
  /** Closes the quick capture window: `window_close` acts on the calling window. */
  close: windowApi.windowClose,
  /** The clipboard text, `""` when it holds none. */
  getClipboard: (): Promise<string> => commands.shellClipboardReadText()
}
