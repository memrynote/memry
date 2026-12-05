import MemryCore
import SwiftUI

// Spec 006 ST38, artboards 23 / 24. The vault open on this iPhone, the other
// vaults in the account (tap to switch to it, which downloads it), and swipe
// to delete from the account after a confirmation. The open vault cannot be
// deleted from inside itself, so its swipe asks which vault opens instead,
// opens that one, then deletes it.
struct VaultsScreen: View {
    let context: SettingsContext
    @State private var vaults: [VaultSummary] = []
    @State private var failure: UserFacingError?
    @State private var deleting: VaultSummary?
    @State private var deletingCurrent = false

    var body: some View {
        List {
            if let failure { Section { ErrorNotice(error: failure, code: nil) } }
            Section(SettingsCopy.onThisPhone) {
                ForEach(vaults.filter { $0.id == context.vaultId }, id: \.id) { vault in
                    let others = vaults.filter { $0.id != vault.id }
                    SettingsRowLabel(title: name(vault), symbol: "externaldrive.fill", value: SettingsCopy.currentVault)
                        .swipeActions(edge: .trailing) {
                            if !others.isEmpty {
                                Button(SettingsCopy.deleteFromAccount) { deletingCurrent = true }
                                    .tint(.red)
                            }
                        }
                        .confirmationDialog(
                            SettingsCopy.deleteVaultTitle(name(vault)),
                            isPresented: $deletingCurrent,
                            titleVisibility: .visible
                        ) {
                            ForEach(others, id: \.id) { other in
                                Button(SettingsCopy.openAndDelete(name(other)), role: .destructive) {
                                    Task { await deleteCurrent(vault, opening: other) }
                                }
                            }
                        } message: {
                            Text(SettingsCopy.deleteCurrentVaultMessage)
                        }
                }
            }
            Section {
                ForEach(vaults.filter { $0.id != context.vaultId }, id: \.id) { vault in
                    Button {
                        Task { await context.vaults.open(vault, source: "switch") }
                    } label: {
                        SettingsRowLabel(title: name(vault), symbol: "externaldrive", value: SettingsCopy.openVault)
                    }
                    .accessibilityIdentifier("settings.vault.\(vault.id)")
                    .swipeActions(edge: .trailing) {
                        // Tinted, not `role: .destructive`: a destructive swipe
                        // removes the row, and the confirmation on it with it.
                        Button(SettingsCopy.deleteFromAccount) { deleting = vault }
                            .tint(.red)
                    }
                    // On the row, so the popover points at it on iPad.
                    .confirmationDialog(
                        SettingsCopy.deleteVaultTitle(name(vault)),
                        isPresented: Binding(get: { deleting?.id == vault.id }, set: { if !$0 { deleting = nil } }),
                        titleVisibility: .visible
                    ) {
                        Button(SettingsCopy.deleteFromAccount, role: .destructive) { Task { await delete(vault) } }
                    } message: {
                        Text(SettingsCopy.deleteVaultMessage)
                    }
                }
            } header: {
                Text(SettingsCopy.inAccount)
            } footer: {
                SettingsFooter(SettingsCopy.vaultsFooter(context.account.billing?.maxVaults))
            }
        }
        .settingsList()
        .navigationTitle(SettingsCopy.vaults)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func name(_ vault: VaultSummary) -> String {
        guard let name = vault.name, !name.isEmpty else { return SettingsCopy.unnamedVault }
        return name
    }

    private func load() async {
        do {
            vaults = try await context.vaults.accountVaults()
            failure = nil
        } catch {
            failure = ErrorMapping.userFacing(error)
        }
    }

    /// Opens `other`, then deletes `current`. The open replaces this screen,
    /// so the deletion runs on the account, which outlives it, and a refusal
    /// is logged; the vault then still shows here, deletable by its swipe.
    private func deleteCurrent(_ current: VaultSummary, opening other: VaultSummary) async {
        let account = context.account
        let selection = context.vaults
        await selection.open(other, source: "switch")
        guard case let .opened(opened) = selection.phase, opened.id == other.id else { return }
        if let error = await account.deleteVault(current.id) {
            Log.sync.error("the previous vault could not be deleted after switching", .code(error.code))
        }
    }

    private func delete(_ vault: VaultSummary) async {
        guard vault.id != context.vaultId else { return }
        deleting = nil
        if let error = await context.account.deleteVault(vault.id) {
            failure = error
        } else {
            vaults.removeAll { $0.id == vault.id }
        }
    }
}
