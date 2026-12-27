import MemryCore
import SwiftUI

// T155's screen. Every vault on the account, and the one the phone opens.
//
// **Tokens only** (T160). No font, colour, spacing or radius literal appears
// below; `DESIGN.md` is reached through `Tokens` and the two action modifiers,
// so a theme or a contrast fix lands here without this file being edited.
//
// **Logical edges only.** SwiftUI's `.leading`/`.trailing` are already
// direction-relative, so RTL is the default rather than a pass; there is no
// `.left` or `.right` anywhere in the target. Dynamic Type comes from the type
// roles, and reduce-motion is branched inside `calmAnimation` on every
// evaluation rather than read once into a flag.
//
// **An account never reads as having no vault.** The signed-in registry gives
// an empty account the local vault, as desktop does. A registry that would not
// load gets an error with a retry, never an empty list: that is the bug the
// core's reader already had once.

struct VaultListView: View {
    let model: VaultSelectionViewModel
    var reconnect: (() -> Void)? = nil
    @Environment(\.encryptionGate) private var encryptionGate

    /// T156's hand-off, and the only edge out of this screen.
    ///
    /// An opened vault stops being a notice and becomes the browse surface.
    /// It replaces this view rather than nesting inside it: `NotesListView`
    /// owns a `NavigationStack`, and a stack inside this `ScrollView` would be
    /// a scroll view inside a scroll view with no bounded height. The switch
    /// is handed on so it stays reachable from there (FR-021).
    var body: some View {
        if case let .opened(summary) = model.phase, let vault = model.vault {
            opened(vault, summary)
        } else {
            selection
        }
    }

    /// T237, and the answer to spec-defect 136.
    ///
    /// **The browse screen sits under the pull.** Before this, an opened vault
    /// went straight to `NotesListView`, which reads a local database that
    /// nothing on the FFI surface had ever put a row in — so a phone that had
    /// never synced showed "no notes" against an account holding ninety-four.
    /// `VaultFillView` runs the first sync when `isFirstSyncComplete()` (one
    /// local row, no request) says it has not finished, and shows the browse
    /// screen the whole time, with the run as a strip above it.
    ///
    /// With no filler — a caller that supplied no `VaultFillerMinting` — the
    /// old path is what runs. That is deliberate: browsing what is already on
    /// the phone is still correct, it is simply not the whole story.
    private func opened(_ vault: Vault, _ summary: VaultSummary) -> some View {
        VStack(spacing: 0) {
            if let gate = encryptionGate, let gateState = gate.state, gateState.isPending {
                EncryptionGateNotice(state: gateState) { gate.requestGate() }
                    .transition(.opacity)
            }
            if let removed = model.removedVault {
                RemovedVaultNotice(export: removed, dismiss: model.dismissRemovedVaultNotice)
                    .padding(.horizontal, Tokens.Space.screenInline)
                    .padding(.vertical, Tokens.Space.inset)
            }
            if let reconnect {
                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    Text("Your session has expired.")
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    Button("Sign in again", action: reconnect).memrySecondaryAction()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Tokens.Space.screenInline)
                .padding(.vertical, Tokens.Space.inset)
            } else if let notice = model.registryNotice {
                RegistryNotice(error: notice, isRechecking: model.isRecheckingRegistry) {
                    Task { await model.registryReachable() }
                }
                .transition(.opacity)
            }
            if reconnect == nil, let filler = model.filler {
                let registryOutage = model.registryNotice.map(VaultFillViewModel.isTransientOutage) ?? false
                VaultFillView(filler: filler, registryOutage: registryOutage) {
                    browse(vault, summary, filler)
                }
            } else {
                browse(vault, summary, nil)
            }
        }
        .calmAnimation(.normal, value: model.registryNotice == nil)
        .calmAnimation(.normal, value: encryptionGate?.state)
        .task(id: ObjectIdentifier(model)) { await model.watchRegistryTriggers() }
        .sheet(item: Binding(get: { model.localPrompt }, set: { model.localPrompt = $0 })) { prompt in
            LocalVaultPromptSheet(prompt: prompt, model: model)
        }
    }

    private func browse(
        _ vault: Vault,
        _ summary: VaultSummary,
        _ filler: (any VaultFilling)?
    ) -> some View {
        // The tab shell, not the notes screen directly: an opened vault is the
        // whole product surface, and Notes is one of its five tabs. One search
        // handle and one browse model serve every scope of the opened vault.
        VaultSearchScope(vault: vault, filler: filler, secureStore: model.secureStore) { sharedSearch, sharedBrowse in
            VaultTasksScope(
                vault: vault,
                secureStore: model.secureStore,
                filler: filler,
                sharedSearch: .shared(sharedSearch)
            ) { tasksStore, tasksFailure in
                VaultCalendarScope(vault: vault, secureStore: model.secureStore, filler: filler, tasks: tasksStore) {
                VaultInboxScope(vault: vault, secureStore: model.secureStore, filler: filler) {
                    VaultSettingsScope(
                        vault: vault,
                        model: model,
                        tasks: tasksStore,
                        tasksFailed: tasksFailure != nil,
                        sharedBrowse: sharedBrowse
                    ) { settings, browse in
                    VaultJournalScope(
                        vault: vault,
                        secureStore: model.secureStore,
                        isSyncing: tasksStore?.isSyncing ?? false,
                        tasksStore: tasksStore,
                        filler: filler,
                        sharedSearch: .shared(sharedSearch),
                        linkIndexStore: sharedBrowse.linkIndexStore
                    ) {
                        VaultTabsView(
                            switchVault: model.isSwitchable && reconnect == nil ? { Task { await model.chooseAgain() } } : nil,
                            vaultName: VaultLabel(summary).text,
                            settings: settings,
                            notes: {
                                NotesListView(model: sharedBrowse)
                                    .id(ObjectIdentifier(sharedBrowse))
                            }, tasks: {
                                TasksTabContent(store: tasksStore, failure: tasksFailure)
                            }, journal: {
                                JournalTabContent()
                            }, more: {
                                // Settings spec: More › Settings, built next to the tasks store.
                                MoreTabView(context: settings, browse: browse)
                            }
                        )
                        .environment(\.handoffVaultId, summary.id)
                    }
                    }
                }
                }
            }
        }
        .id(summary.id)
        .semanticEmbedding(vault: vault)
        .widgetSnapshots(vault: vault, secureStore: model.secureStore, filler: filler)
    }

    private var selection: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.section) {
                if let removed = model.removedVault {
                    RemovedVaultNotice(export: removed, dismiss: model.dismissRemovedVaultNotice)
                }
                switch model.phase {
                case .loading, .opening:
                    // Drawn by `workingNotice`, centred over the whole screen.
                    EmptyView()
                case let .choosing(summaries):
                    header(
                        String(localized: "Choose a vault"),
                        String(
                            localized: """
                                This account holds more than one. \
                                Memry opens the one you pick on this \(ThisDevice.noun).
                                """
                        )
                    )
                    VaultChoiceList(summaries: summaries) { summary in
                        Task { await model.open(summary) }
                    }
                case .empty:
                    // Unreachable in production: both registries list the
                    // local vault, which the signed-in one creates for an
                    // empty account. A retry reads the registry again.
                    header(String(localized: "Your vault could not be opened"), nil)
                    retry(String(localized: "Try again"))
                case .offline:
                    header(
                        String(localized: "Connect to the internet to load your vaults"),
                        String(
                            localized: """
                                This \(ThisDevice.noun) has no vault yet. \
                                Memry needs a connection to download one the first time.
                                """
                        )
                    )
                    retry(String(localized: "Try again"))
                case let .unreadable(error):
                    header(String(localized: "Your vaults could not be loaded"), nil)
                    ErrorNotice(error: error, code: nil)
                    retry(String(localized: "Try again"))
                case let .opened(summary):
                    OpenedVaultNotice(label: VaultLabel(summary))
                    if model.isSwitchable {
                        retry(String(localized: "Switch vault"))
                    }
                case let .failedToOpen(summary, error):
                    header(String(localized: "\(VaultLabel(summary).text) could not be opened"), nil)
                    ErrorNotice(error: error, code: nil)
                    retry(
                        model.isSwitchable ? String(localized: "Choose another vault") : String(localized: "Try again")
                    )
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .measuredColumn(Tokens.Size.form)
            .padding(.horizontal, Tokens.Space.screenInline)
            .padding(.vertical, Tokens.Space.screenBlock)
        }
        .background(Tokens.Canvas.background.color)
        // A screen with nothing else on it centres its wait in the window, as
        // `LaunchView` does, instead of hanging it from the top. It is an
        // overlay so the scroll view, the column and the padding are the same
        // in every phase: the list or the error that replaces it lays out
        // where it always did, and nothing is measured, so the spinner is at
        // the centre on the first frame (#6680).
        .overlay { workingNotice }
        .calmAnimation(.normal, value: model.phase)
        .task(id: ObjectIdentifier(model)) { await model.load() }
    }

    @ViewBuilder
    private var workingNotice: some View {
        switch model.phase {
        case .loading:
            working(String(localized: "Looking for your vaults"))
        case let .opening(summary):
            working(String(localized: "Opening \(VaultLabel(summary).text)"))
        default:
            EmptyView()
        }
    }

    private func header(_ title: String, _ detail: String?) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Text(title)
                .font(Tokens.Typography.screenTitle.font)
                .foregroundStyle(Tokens.Text.primary.color)
            if let detail {
                Text(detail)
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Two sentences are one thought. VoiceOver should not stop between them
        // and lose the half that says what to do.
        .accessibilityElement(children: .combine)
    }

    /// Words, never a bare spinner, and never a duration: an open runs the
    /// database migrations and there is no honest number to show for that.
    private func working(_ what: String) -> some View {
        ProgressView { Text(what) }
            .progressViewStyle(.circular)
            .font(Tokens.Typography.supporting.font)
            .tint(Tokens.Text.secondary.color)
            .multilineTextAlignment(.center)
            .padding(.horizontal, Tokens.Space.screenInline)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func retry(_ title: String) -> some View {
        Button(title) { Task { await model.chooseAgain() } }
            .memrySecondaryAction()
    }
}

/// The registry could not be read, and the vault opened from this device.
/// Above the vault, never in its way. It goes once the account answers: on
/// Try again, or on a trigger the model watches (#5524).
private struct RegistryNotice: View {
    let error: UserFacingError
    let isRechecking: Bool
    let recheck: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            ErrorNotice(error: error, code: nil)
            Button(isRechecking ? String(localized: "Checking…") : String(localized: "Try again"), action: recheck)
                .memrySecondaryAction()
                .disabled(isRechecking)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Tokens.Space.screenInline)
        .padding(.vertical, Tokens.Space.inset)
        .background(Tokens.Canvas.background.color)
    }
}

/// The rows. One button per vault, at the 44pt floor, with the id nowhere on
/// screen — it identifies content and reads as noise.
private struct VaultChoiceList: View {
    let summaries: [VaultSummary]
    let choose: (VaultSummary) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            ForEach(summaries, id: \.id) { summary in
                Button { choose(summary) } label: {
                    VaultRowLabel(label: VaultLabel(summary))
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
                .blockSurface(radius: Tokens.Radius.control)
                .accessibilityLabel(VaultLabel(summary).text)
                .accessibilityHint("Opens this vault on this \(ThisDevice.noun).")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One row's text.
///
/// A vault with no name, and a vault whose name is empty, are rendered as
/// placeholders rather than as blank rows — and they say different things,
/// because `VaultSummary.name` keeps them apart deliberately.
private struct VaultRowLabel: View {
    let label: VaultLabel

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            // The mark, not a padlock: every vault on this screen is locked,
            // so a padlock on all three rows distinguishes nothing.
            MemryMark()
                .fill(Tokens.Text.secondary.color)
                .frame(width: 20 * MemryMark.aspectRatio, height: 20)
                .frame(width: Tokens.Size.minimumHitArea - Tokens.Space.small,
                       height: Tokens.Size.minimumHitArea - Tokens.Space.small)
                .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
            Text(label.text)
                .font(Tokens.Typography.heading.font)
                .foregroundStyle(label.isPlaceholder
                    ? Tokens.Text.secondary.color
                    : Tokens.Text.primary.color)
            Spacer(minLength: Tokens.Space.tight)
            Image(systemName: "chevron.forward")
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .padding(Tokens.Space.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        // A plain button hit-tests only what it draws; without this the gap
        // between the name and the chevron ignored taps.
        .contentShape(.rect)
    }
}

/// What the phone shows once a vault is open.
///
/// Deliberately thin: the folder tree is T156's and the note is T157's, and
/// this is the surface they replace. It exists so that a successful open is
/// visibly a success rather than a screen that does not change.
private struct OpenedVaultNotice: View {
    let label: VaultLabel

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Text(label.text)
                .font(Tokens.Typography.screenTitle.font)
                .foregroundStyle(label.isPlaceholder
                    ? Tokens.Text.secondary.color
                    : Tokens.Text.primary.color)
            Text("This vault is open on this \(ThisDevice.noun).")
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
