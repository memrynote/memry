// Playwright serializes each callback into the Electron renderer. Keep them self-contained.
export const vaultIsOpen = async () => (await window.api.vault.getStatus())?.isOpen
export const noteIdByPath = async (path) => (await window.api.notes.getByPath(path))?.id
export const exportPdf = (input) => window.api.notes.exportPdf(input)
