import Observation

// A capture's confirmation toast and how long it stays: the shell's (Quick
// Capture and every Lens save, on Home beside its "+" and over every other
// page, `VaultTabsView`) and the editor's Scan document (`EditorScanSources`).
// It lives `lifetime` from when it shows.
//
// **A save under a sheet waits for the sheet** (#6667). Every capture saves
// while its sheet or cover still covers the page. A toast shown at Save spent
// the dismiss animation's time under the sheet, and all of it when the
// dismiss was slow, so a scan from the Notes "+" showed no toast. A route's
// sheet reports `sheetOpened` when it appears and `sheetGone` from its
// `onDismiss`; a receipt saved while a sheet is up shows once it is gone,
// and one saved with no sheet up (a save that finished after a swipe-down)
// shows at once, so nothing waits on a sheet that will never close.

@MainActor
@Observable
final class CaptureToastState<Receipt: Equatable> {
    static var lifetime: Duration { .seconds(4) }

    private(set) var receipt: Receipt?
    /// Counts showings, so two equal receipts each get a full lifetime.
    /// Key `task(id:)` on it.
    private(set) var showing = 0
    @ObservationIgnored private var held: Receipt?
    @ObservationIgnored private var sheetUp = false

    func sheetOpened() {
        sheetUp = true
    }

    /// A save: shows once the sheet is gone, or now when none is up.
    func hold(_ receipt: Receipt) {
        if sheetUp {
            held = receipt
        } else {
            show(receipt)
        }
    }

    /// The sheet is gone: shows the held receipt, if any.
    func sheetGone() {
        sheetUp = false
        guard let held else { return }
        self.held = nil
        show(held)
    }

    func clear() {
        receipt = nil
    }

    /// Clears the receipt `lifetime` after it shows. A newer showing cancels
    /// the wait (`task(id: showing)`) and stays.
    func expire(sleep: (Duration) async throws -> Void) async {
        guard receipt != nil else { return }
        let timed = showing
        do {
            try await sleep(Self.lifetime)
        } catch {
            return
        }
        if showing == timed { receipt = nil }
    }

    private func show(_ receipt: Receipt) {
        self.receipt = receipt
        showing += 1
    }
}
