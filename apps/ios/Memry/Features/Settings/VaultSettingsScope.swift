import MemryCore
import SwiftUI

extension EnvironmentValues {
    /// True once `VaultSettingsScope` has built `browse` and `capture` (or
    /// determined the vault cannot build them). Defaults to `true` outside it.
    @Entry var vaultSettingsReady = true
}

// Spec 006 ST20/ST22. Builds the Settings context once per opened vault, next
// to the tasks store, and keeps it fresh: synced settings re-read after every
// sync pass and on each return to the foreground.
struct VaultSettingsScope<Content: View>: View {
    let vault: Vault
    let model: VaultSelectionViewModel
    let tasks: TasksStore?
    var tasksFailed = false
    var sharedBrowse: VaultBrowseViewModel? = nil
    @ViewBuilder let content: (SettingsContext?, VaultBrowseViewModel?) -> Content
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.requestVaultSync) private var requestVaultSync
    @State private var context: SettingsContext?
    @State private var browse: VaultBrowseViewModel?
    @State private var capture: QuickCapture?
    @State private var readyVaultId: String?
    @Environment(\.inboxStore) private var inboxStore
    @Environment(\.semanticSearch) private var semanticSearch
    @Environment(\.encryptionGate) private var encryptionGate
    @State private var billingRouter = BillingRouter.shared

    private var isReady: Bool {
        readyVaultId == vault.id() || model.secureStore == nil || tasksFailed
    }

    var body: some View {
        content(context, browse)
            // The shell's search sheet reads the same browse surface.
            .environment(\.vaultBrowse, browse)
            .environment(\.settingsContext, context)
            .environment(\.quickCapture, capture)
            .environment(\.vaultSettingsReady, isReady)
            .memryAppearance()
            .task(id: tasks?.vaultId) { await make() }
            // Asked for from Settings, or before a sign-in that has now
            // finished: the sheet shows over whichever vault is open.
            .sheet(isPresented: $billingRouter.showsPlans) {
                PlansView(session: model.session)
            }
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active, let context else { return }
                Task { await context.store.refreshIfChanged() }
            }
            .onChange(of: encryptionGate?.storeKitRevision) { _, _ in
                guard let gate = encryptionGate, let status = gate.lastBilling else { return }
                context?.account.applied(status)
                // Only attach and sync once the encryption gate allows sync; if
                // key setup is needed, `AuthRootView` presents setup first.
                if gate.allowsSync, LocalVaultStore().isUnattached(vault.id()) {
                    Task { await model.load() }
                }
            }
    }

    private func make() async {
        guard let tasks, context?.vaultId != vault.id(), let secureStore = model.secureStore else { return }
        do {
            let settings = try vault.settings(store: secureStore)
            let content = try vault.tasks(store: secureStore)
            let store = SettingsStore(core: settings, vaultId: vault.id())
            store.requestSync = { tasks.scheduleSync() }
            store.notificationSettingsChanged = { ReminderScheduler.shared.scheduleRefill() }
            ReminderScheduler.shared.attach(tasks: tasks, settings: store)
            let account = AccountModel(session: model.session, filler: model.filler)
            let gate = encryptionGate
            if let lastBilling = gate?.lastBilling {
                account.applied(lastBilling)
            }
            account.onBillingUpdated = { [weak gate] status in
                await gate?.applyBilling(status)
            }
            let made = SettingsContext(
                store: store,
                tasks: tasks,
                content: content,
                notes: vault.notes(),
                account: account,
                vaults: model,
                vaultId: vault.id(),
                vault: vault
            )
            tasks.syncFinished = { succeeded in
                account.syncFinished(succeeded)
                Task {
                    await store.refreshIfChanged()
                    ReminderScheduler.shared.scheduleRefill()
                }
            }
            let madeBrowse = sharedBrowse ?? VaultBrowseViewModel(
                vault: vault, executor: .shared, filler: model.filler, store: secureStore,
                semantic: semanticSearch as? SemanticSearch
            )
            if madeBrowse.requestSync == nil {
                madeBrowse.requestSync = requestVaultSync ?? { tasks.scheduleSync() }
            }
            browse = madeBrowse
            capture = QuickCapture(vault: vault, secureStore: secureStore, tasks: tasks, inbox: inboxStore, browse: madeBrowse)
            context = made
            readyVaultId = vault.id()
            await store.load()
            await account.load()
        } catch {
            readyVaultId = vault.id()
            let mapped = ErrorMapping.userFacing(error)
            Log.core.error("settings could not be opened for this vault", .code(mapped.code))
        }
    }
}
