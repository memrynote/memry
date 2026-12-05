import SwiftUI

// Quick capture and vault switching, as toolbar items the Notes page carries
// while Home is hidden (`VaultTab.isShown`). The shell owns both actions and
// hands them down through the environment, as it does search.

extension EnvironmentValues {
    /// Opens the shell's quick capture sheet. `nil` outside the vault shell.
    @Entry var openQuickCapture: (@MainActor () -> Void)?
    /// Closes this vault for the vault list. `nil` when the account holds one
    /// vault and there is nothing to switch to.
    @Entry var switchVault: (@MainActor @Sendable () -> Void)?
}

struct QuickCaptureToolbarItem: ToolbarContent {
    @Environment(\.openQuickCapture) private var openQuickCapture

    var body: some ToolbarContent {
        if let openQuickCapture {
            ToolbarItem(placement: .topBarTrailing) {
                Button(QuickCaptureCopy.commandTitle, systemImage: "tray.and.arrow.down") { openQuickCapture() }
                    .accessibilityHint(QuickCaptureCopy.addHint)
                    .accessibilityIdentifier("capture.open")
            }
        }
    }
}

struct SwitchVaultToolbarItem: ToolbarContent {
    @Environment(\.switchVault) private var switchVault

    var body: some ToolbarContent {
        if let switchVault {
            ToolbarItem(placement: .topBarLeading) {
                Button("Switch vault", systemImage: "lock.square") { switchVault() }
            }
        }
    }
}
