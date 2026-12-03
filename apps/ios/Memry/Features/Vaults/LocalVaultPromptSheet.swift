import MemryCore
import SwiftUI

// The question `LocalVaultPrompt` asks, over the account's vault. Desktop asks
// the same one (`vault-binding-dialog.tsx`); here the plan is full, so adding
// the vault as a second synced one is not offered, a plan with room is.

enum LocalVaultCopy {
    static func title(_ local: String) -> String { "\u{201C}\(local)\u{201D} isn\u{2019}t in your account" }

    static func detail(local: String, target: String, billing: BillingStatus?) -> String {
        let plan = billing.flatMap { PaidPlan(rawValue: $0.plan)?.title }.map { "Your \($0) plan" } ?? "Your plan"
        let count = billing.map { $0.maxVaults == 1 ? "1 vault" : "\($0.maxVaults) vaults" }
        let room = count.map { "\(plan) syncs \($0), and \u{201C}\(target)\u{201D} already uses it." }
            ?? "\(plan) has no room for another synced vault."
        return "The \u{201C}\(local)\u{201D} vault on this \(ThisDevice.noun) has notes that aren\u{2019}t in your account. "
            + room + " Nothing leaves this \(ThisDevice.noun) until you choose."
    }

    static func merge(_ target: String) -> String { "Merge into \u{201C}\(target)\u{201D}" }
    static func mergeDetail(_ target: String) -> String {
        "Its notes move into \u{201C}\(target)\u{201D} and sync to your other devices."
    }

    static let keep = "Keep on this \(ThisDevice.noun)"
    static let keepDetail = "It stays here and doesn\u{2019}t sync. Switch to it from the vault switcher."
    static let plans = "See plans with more vaults"
    static let notNow = "Not now"

    // The account card and sidebar while the kept vault is open.
    static let line = "Not synced"
    static func cardDetail(_ billing: BillingStatus) -> String {
        let plan = PaidPlan(rawValue: billing.plan)?.title ?? SettingsLabels.plan(billing.plan)
        let count = billing.maxVaults == 1 ? "1 vault" : "\(billing.maxVaults) vaults"
        return "This vault stays on this \(ThisDevice.noun). Your \(plan) plan syncs \(count), and it is in use."
    }

    static let choose = "Merge or keep this vault"
}

struct LocalVaultPromptSheet: View {
    let prompt: LocalVaultPrompt
    let model: VaultSelectionViewModel
    @Environment(\.dismiss) private var dismiss
    @State private var billing: BillingStatus?
    @State private var isMerging = false

    private var local: String { VaultLabel(prompt.local).text }
    private var target: String { VaultLabel(prompt.target).text }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.section) {
                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    Text(LocalVaultCopy.title(local))
                        .font(Tokens.Typography.screenTitle.font)
                        .foregroundStyle(Tokens.Text.primary.color)
                    Text(LocalVaultCopy.detail(local: local, target: target, billing: billing))
                        .font(Tokens.Typography.body.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                }
                .accessibilityElement(children: .combine)
                if let failure = prompt.failure {
                    ErrorNotice(error: failure, code: nil)
                }
                choice(LocalVaultCopy.merge(target), LocalVaultCopy.mergeDetail(target), primary: true, id: "merge") {
                    isMerging = true
                    Task { await model.mergeLocalVault(prompt) }
                }
                choice(LocalVaultCopy.keep, LocalVaultCopy.keepDetail, primary: false, id: "keep") {
                    model.keepLocalVault()
                }
                Button(LocalVaultCopy.plans) {
                    dismiss()
                    BillingRouter.shared.showsPlans = true
                }
                .memrySecondaryAction()
                .disabled(isMerging)
                .accessibilityIdentifier("localVault.plans")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .measuredColumn(Tokens.Size.form)
            .padding(.horizontal, Tokens.Space.screenInline)
            .padding(.vertical, Tokens.Space.screenBlock)
        }
        .background(Tokens.Canvas.background.color)
        .safeAreaInset(edge: .top) {
            HStack {
                Spacer()
                Button(LocalVaultCopy.notNow) { dismiss() }
                    .disabled(isMerging)
                    .accessibilityIdentifier("localVault.notNow")
            }
            .padding(Tokens.Space.inset)
        }
        .interactiveDismissDisabled(isMerging)
        .task {
            do {
                billing = try await model.session?.billing()
            } catch {
                // The prompt still reads without the plan's name and size.
                Log.sync.error("the plan could not be read for the vault prompt", .code(ErrorMapping.userFacing(error).code))
            }
        }
        .accessibilityIdentifier("localVault.prompt")
    }

    private func choice(
        _ title: String, _ detail: String, primary: Bool, id: String, action: @escaping () -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
            Group {
                if primary {
                    Button(title, action: action).memryPrimaryAction()
                } else {
                    Button(title, action: action).memrySecondaryAction()
                }
            }
            .disabled(isMerging)
            .accessibilityIdentifier("localVault.\(id)")
            Text(detail)
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
