import MemryCore
import SwiftUI

// #4922. Attaches the widget snapshot writer at the vault scope, beside
// `.semanticEmbedding`: one writer per opened vault, written when the vault
// opens, when the scene leaves the foreground, after a sync pass settles,
// when a module switch, the content switch or the accent changes, and when
// the day or the time zone changes. The vault's widget action host (#4932)
// lives beside the writer: it opens once the vault's first sync is done, then
// applies the outbox before each write and when the scene becomes active.
// Both run the background refresh wake (#4936), which a vault that syncs, or
// any vault with the Calendar on, asks for whenever the scene goes to the
// background.

private struct WidgetSnapshotScope: ViewModifier {
    let vault: Vault
    let secureStore: (any SecureStore)?
    let filler: (any VaultFilling)?

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.firstSyncPending) private var firstSyncPending
    @State private var writer: WidgetSnapshotWriter?
    @State private var host: WidgetActionHost?
    @State private var refresh: RefreshShell?
    @State private var local = LocalSettings.shared
    @State private var appearance = AppearanceState.shared

    func body(content: Content) -> some View {
        content
            .task(id: vault.id()) { await attach() }
            .onChange(of: scenePhase) { old, new in
                if new == .active {
                    writer?.refreshTimeZone()
                    writer?.refreshPlacements()
                }
                if new == .active, let host { Task { await host.apply() } }
                // iOS may wake the app to sync while it is away.
                if new == .background,
                   CalendarBackgroundRefresh.asksForWake(syncs: filler != nil, calendarOn: local.isOn(.calendar)) {
                    CalendarBackgroundRefresh.shared.schedule()
                }
                guard old == .active, new != .active, let writer else { return }
                // The write finishes even when the app is suspended next.
                let end = ExchangeHold.application(named: "widget-snapshot").begin()
                Task {
                    await writer.write()
                    end()
                }
            }
            .onChange(of: firstSyncPending) { _, pending in
                if !pending, let host { Task { await host.open() } }
            }
            .onChange(of: local.enabledFeatures) { writer?.request() }
            .onChange(of: local.widgetContent) { writer?.request() }
            .onChange(of: appearance.accentHex) { writer?.request() }
            // Midnight, a daylight-saving change or a new time zone: the
            // Calendar's days are cut where the device is now.
            .onReceive(
                NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)
            ) { _ in writer?.request() }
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
        let refresh = RefreshShell(
            filler: filler, writer: writer, host: attachHost(to: writer, secureStore: secureStore)
        )
        self.refresh = refresh
        CalendarBackgroundRefresh.shared.shell = refresh
        await writer.write()
        for await _ in NotificationCenter.default.notifications(named: .vaultSyncPassSucceeded) {
            writer.syncPassFinished()
        }
        writer.cancelPending()
    }

    /// The vault's action host, which applies the outbox before every write.
    /// A vault whose tasks will not open applies nothing; its actions wait.
    private func attachHost(to writer: WidgetSnapshotWriter, secureStore: any SecureStore) -> WidgetActionHost? {
        do {
            let host = try WidgetActionHost(
                vaultId: vault.id(), tasks: vault.tasks(store: secureStore), filler: filler,
                hold: .application(named: "widget-action")
            )
            self.host = host
            WidgetActionHost.current = host
            host.requestWrite = { [weak writer] in writer?.request() }
            writer.prepare = { await host.drain() }
            if !firstSyncPending { Task { await host.open() } }
            return host
        } catch {
            Log.storage.error("the widget outbox has no host", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
    }
}

extension WidgetSnapshotWriter {
    /// Every file of the snapshot.
    static let exporters: [any WidgetSnapshotExporter] = [
        WidgetMetaExporter(),
        TasksWidgetExporter(),
        CalendarWidgetExporter(),
        InboxWidgetExporter(),
        JournalWidgetExporter(),
        NotesWidgetExporter()
    ]
}

extension View {
    func widgetSnapshots(vault: Vault, secureStore: (any SecureStore)?, filler: (any VaultFilling)?) -> some View {
        modifier(WidgetSnapshotScope(vault: vault, secureStore: secureStore, filler: filler))
    }
}
