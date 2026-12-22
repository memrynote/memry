import MemryCore
import SwiftUI

// #4922. Attaches the widget snapshot writer at the vault scope, beside
// `.semanticEmbedding`: one writer per opened vault, written when the vault
// opens, when the scene leaves the foreground, after a sync pass settles and
// when a module switch, the content switch or the accent changes. The writer
// also follows time-zone changes, including while the app was suspended.

private struct WidgetSnapshotScope: ViewModifier {
    let vault: Vault
    let secureStore: (any SecureStore)?

    @Environment(\.scenePhase) private var scenePhase
    @State private var writer: WidgetSnapshotWriter?
    @State private var local = LocalSettings.shared
    @State private var appearance = AppearanceState.shared

    func body(content: Content) -> some View {
        content
            .task(id: vault.id()) { await attach() }
            .onChange(of: scenePhase) { old, new in
                if new == .active { writer?.refreshTimeZone() }
                guard old == .active, new != .active, let writer else { return }
                // The write finishes even when the app is suspended next.
                let end = ExchangeHold.application(named: "widget-snapshot").begin()
                Task {
                    await writer.write()
                    end()
                }
            }
            .onChange(of: local.enabledFeatures) { writer?.request() }
            .onChange(of: local.widgetContent) { writer?.request() }
            .onChange(of: appearance.accentHex) { writer?.request() }
    }

    /// Writes when the vault opens, then after each sync pass until the
    /// vault's views go away. A vault opened with no keychain writes nothing:
    /// every exporter reads through the core with it.
    private func attach() async {
        // Before the writer records the store's generation, so the retry does
        // not retire it.
        WidgetSnapshots.retryFailedClear()
        guard let secureStore else { return }
        let writer = WidgetSnapshotWriter(
            vault: vault, secureStore: secureStore, exporters: WidgetSnapshotWriter.exporters
        )
        self.writer = writer
        WidgetSnapshotWriter.current = writer
        await writer.write()
        for await _ in NotificationCenter.default.notifications(named: .vaultSyncPassSucceeded) {
            writer.syncPassFinished()
        }
        writer.cancelPending()
    }
}

extension WidgetSnapshotWriter {
    /// Every file of the snapshot.
    static let exporters: [any WidgetSnapshotExporter] = [
        WidgetMetaExporter(), TasksWidgetExporter(), NotesWidgetExporter()
    ]
}

extension View {
    func widgetSnapshots(vault: Vault, secureStore: (any SecureStore)?) -> some View {
        modifier(WidgetSnapshotScope(vault: vault, secureStore: secureStore))
    }
}
