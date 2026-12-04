import Observation

// The shell's one capture confirmation: Quick Capture's and every Lens
// save's toast, on Home beside its "+" and over every other page
// (`VaultTabsView`). It lives `lifetime` from when it shows.
//
// **A save under a sheet waits for the sheet** (#6667). A Lens save happens
// while its sheet still covers the page. A receipt shown at Save spent the
// dismiss animation's time under the sheet, and all of it when the dismiss
// was slow, so the Notes route showed no toast. `hold` keeps it until
// `sheetGone`, so every route shows it for the same time.

@MainActor
@Observable
final class CaptureToastState {
    static let lifetime: Duration = .seconds(4)

    private(set) var receipt: CaptureReceipt?
    @ObservationIgnored private var held: CaptureReceipt?

    /// A capture made with nothing over the page: shows now.
    func show(_ receipt: CaptureReceipt) {
        self.receipt = receipt
    }

    /// A save made under a sheet: shows once `sheetGone()` runs.
    func hold(_ receipt: CaptureReceipt) {
        held = receipt
    }

    /// The sheet is gone: shows the held receipt, if any.
    func sheetGone() {
        guard let held else { return }
        self.held = nil
        show(held)
    }

    func clear() {
        receipt = nil
    }

    /// Clears the shown receipt `lifetime` after it shows. A newer receipt
    /// cancels the wait (`task(id:)`), and the newer one stays.
    func expire(sleep: (Duration) async throws -> Void) async {
        guard receipt != nil else { return }
        do {
            try await sleep(Self.lifetime)
        } catch {
            return
        }
        receipt = nil
    }
}
