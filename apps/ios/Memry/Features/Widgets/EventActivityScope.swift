import MemryCore
import SwiftUI

// #4938. Attaches the Live Activity reconciler at the vault scope, beside the
// calendar store: it reconciles when the vault opens, when the scene becomes
// active and when it leaves active, after the calendar store re-reads its
// windows (a write, a load, a sync pass), after a vault sync pass, when the
// setting, its lead time, the content switch or a module switch changes, and
// at a day or time zone change. When the vault's views go away (the vault
// closed, the account signed out), every activity ends.

private struct EventActivityScope: ViewModifier {
    let vault: Vault
    let secureStore: (any SecureStore)?
    let calendar: CalendarStore?

    @Environment(\.scenePhase) private var scenePhase
    @State private var reconciler: EventActivityReconciler?
    @State private var local = LocalSettings.shared

    func body(content: Content) -> some View {
        content
            .task(id: vault.id()) { await attach() }
            .onChange(of: scenePhase) { old, new in
                guard old == .active || new == .active, let reconciler else { return }
                // The ends finish even when the app is suspended next.
                let end = ExchangeHold.application(named: "live-activity").begin()
                let run = reconciler.request()
                Task {
                    await run.value
                    end()
                }
            }
            .onChange(of: calendar?.refreshes) { reconciler?.request() }
            .onChange(of: local.calendarLiveActivity) { reconciler?.request() }
            .onChange(of: local.calendarLiveActivityLead) { reconciler?.request(replacePending: true) }
            .onChange(of: local.widgetContent) { reconciler?.request() }
            .onChange(of: local.enabledFeatures) { reconciler?.request() }
            .onReceive(
                NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)
            ) { _ in reconciler?.request() }
    }

    /// Reconciles until the vault's views go away, then ends every activity.
    /// A vault opened with no keychain reads no event: it ends them at once.
    private func attach() async {
        reconciler?.retire()
        reconciler = nil
        guard let secureStore else {
            await EventActivities.endAll()
            return
        }
        let read = EventActivityReconciler.read(vault: vault, secureStore: secureStore)
        let reconciler = EventActivityReconciler(read: read)
        self.reconciler = reconciler
        CalendarBackgroundRefresh.shared.reconciler = reconciler
        reconciler.request()
        for await _ in NotificationCenter.default.notifications(named: .vaultSyncPassSucceeded) {
            reconciler.request()
        }
        reconciler.retire()
        await EventActivities.endAll()
    }
}

extension View {
    func eventActivities(vault: Vault, secureStore: (any SecureStore)?, calendar: CalendarStore?) -> some View {
        modifier(EventActivityScope(vault: vault, secureStore: secureStore, calendar: calendar))
    }
}
