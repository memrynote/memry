import Observation

// A capture's confirmation toast and how long it stays: the shell's (Quick
// Capture and every Lens save, on Home beside its "+" and over every other
// page, `VaultTabsView`) and the editor's Scan document (`EditorScanSources`).
// It lives `lifetime` from when it shows.
//
// **A save under a sheet waits for the sheet** (#6667). Every capture saves
// while its sheet or cover still covers the page. A toast shown at Save spent
// the dismiss animation's time under the sheet, and all of it when the
// dismiss was slow, so a scan from the Notes "+" showed no toast. A save can
// only `hold` its receipt; the sheet's `onDismiss` calls `sheetGone`, so every
// route shows it for the same time.

@MainActor
@Observable
final class CaptureToastState<Receipt: Equatable> {
    static var lifetime: Duration { .seconds(4) }

    private(set) var receipt: Receipt?
    @ObservationIgnored private var held: Receipt?

    /// A save made under a sheet: shows once `sheetGone()` runs.
    func hold(_ receipt: Receipt) {
        held = receipt
    }

    /// The sheet is gone: shows the held receipt, if any.
    func sheetGone() {
        guard let held else { return }
        self.held = nil
        receipt = held
    }

    func clear() {
        receipt = nil
    }

    /// Clears the shown receipt `lifetime` after it shows. A newer receipt
    /// cancels the wait (`task(id:)`) and stays.
    func expire(sleep: (Duration) async throws -> Void) async {
        guard let shown = receipt else { return }
        do {
            try await sleep(Self.lifetime)
        } catch {
            return
        }
        if receipt == shown { receipt = nil }
    }
}
