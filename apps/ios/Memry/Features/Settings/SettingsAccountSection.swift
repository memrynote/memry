import MemryCore
import StoreKit
import SwiftUI

// The account card at the top of Settings, in its five states: the free
// vault on this iPhone, a signed-in vault that needs a plan, a local vault a
// full paid plan could not take, a free account, and a paid one. Only the paid
// card opens Account; the others lead to sign-in or to the plans sheet.
struct SettingsAccountSection: View {
    let context: SettingsContext
    @Environment(\.startSignIn) private var startSignIn
    @Environment(\.encryptionGate) private var encryptionGate
    @State private var store = StoreKitBilling.shared
    /// Presented from here: Settings is itself presented, so the vault-level
    /// sheet cannot show over it.
    @State private var showsPlans = false

    var body: some View {
        switch state {
        case .local:
            Section {
                VStack(alignment: .leading, spacing: Tokens.Space.medium) {
                    SettingsAccountCard(title: BillingCopy.onThisDevice, line: BillingCopy.localLine, dot: nil)
                    Text(BillingCopy.localDetail)
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    HStack(spacing: Tokens.Space.small) {
                        Button(BillingCopy.signIn) { startSignIn?() }
                            .memryPrimaryAction()
                            .accessibilityIdentifier("settings.account.signIn")
                        Button(BillingCopy.createAccount) { startSignIn?() }
                            .memrySecondaryAction()
                            .accessibilityIdentifier("settings.account.createAccount")
                    }
                }
                .padding(.vertical, Tokens.Space.tight)
            }
            unlockSection
        case let .setupNeeded(email, plan):
            pendingGateSection(email: email, plan: plan, gateState: .setupNeeded(planName: plan))
        case let .unlockNeeded(email, plan):
            pendingGateSection(email: email, plan: plan, gateState: .unlockNeeded)
        case let .needsPlan(email):
            Section {
                NavigationLink(value: SettingsRoute.account) {
                    SettingsAccountCard(email: email, line: BillingCopy.needsPlanLine, dot: .offline)
                }
                .settingsRowSelection(.account)
                .accessibilityIdentifier("settings.row.account")
            } footer: {
                SettingsFooter(BillingCopy.needsPlanDetail)
            }
            unlockSection
        case let .vaultLimit(billing):
            Section {
                NavigationLink(value: SettingsRoute.account) {
                    SettingsAccountCard(email: billing.email, line: LocalVaultCopy.line, dot: .offline)
                }
                .settingsRowSelection(.account)
                .accessibilityIdentifier("settings.row.account")
                Button(LocalVaultCopy.choose) { Task { await context.vaults.askAboutLocalVault() } }
                    .accessibilityIdentifier("settings.account.localVaultChoice")
            } footer: {
                SettingsFooter(LocalVaultCopy.cardDetail(billing))
            }
        case let .free(email):
            Section {
                NavigationLink(value: SettingsRoute.account) {
                    SettingsAccountCard(email: email, line: BillingCopy.freeLine, dot: .offline)
                }
                .settingsRowSelection(.account)
                .accessibilityIdentifier("settings.row.account")
            }
            unlockSection
        case .paid:
            Section {
                NavigationLink(value: SettingsRoute.account) {
                    SettingsAccountCard(
                        email: context.account.email,
                        line: SyncStatusText.cardLine(context),
                        dot: SyncStatusText.dot(context)
                    )
                }
                .settingsRowSelection(.account)
                .accessibilityIdentifier("settings.row.account")
            }
        }
    }

    private var state: AccountCardState {
        .of(context, encryptionGate: encryptionGate?.state)
    }

    @ViewBuilder
    private func pendingGateSection(
        email: String?,
        plan: String?,
        gateState: EncryptionGateState
    ) -> some View {
        if let copy = gateState.pendingAction {
            Section {
                NavigationLink(value: SettingsRoute.account) {
                    SettingsAccountCard(
                        email: email,
                        line: SyncStatusText.pendingCardLine(copy.statusTitle, plan: plan),
                        dot: .pending
                    )
                }
                .settingsRowSelection(.account)
                .accessibilityIdentifier("settings.row.account")
                SettingsActionRow(
                    title: copy.actionTitle,
                    symbol: copy.symbol,
                    identifier: copy.actionIdentifier
                ) {
                    encryptionGate?.requestGate()
                }
            }
        }
    }

    /// The one tinted row: the way to the plans sheet.
    private var unlockSection: some View {
        Section {
            // A row of the grouped list, not `ChoiceRow`: its own border would
            // draw a card inside the list's card.
            Button { showsPlans = true } label: {
                HStack(spacing: Tokens.Space.medium) {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .font(Tokens.Typography.heading.font)
                        .foregroundStyle(Tokens.Tint.base.color)
                        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                        .background(Tokens.Tint.base.color.opacity(0.1), in: .rect(cornerRadius: Tokens.Radius.card))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                        Text(BillingCopy.unlockSync)
                            .font(Tokens.Typography.heading.font)
                            .foregroundStyle(Tokens.Text.primary.color)
                        Text(BillingCopy.unlockDetail(store.product(.plus, .monthly)?.displayPrice))
                            .font(Tokens.Typography.supporting.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                            .multilineTextAlignment(.leading)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.forward")
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .accessibilityHidden(true)
                }
                .padding(.vertical, Tokens.Space.tight)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .sheet(isPresented: $showsPlans) { PlansView(session: context.account.session) }
            .accessibilityIdentifier("settings.account.unlockSync")
        }
        .task { await store.loadProducts() }
    }
}

extension AccountCardState {
    @MainActor static func of(
        _ context: SettingsContext,
        encryptionGate: EncryptionGateState? = nil
    ) -> AccountCardState {
        of(
            hasSession: context.account.hasSession,
            billing: context.account.billing,
            vaultIsUnattached: LocalVaultStore().isUnattached(context.vaultId),
            encryptionGate: encryptionGate
        )
    }
}
