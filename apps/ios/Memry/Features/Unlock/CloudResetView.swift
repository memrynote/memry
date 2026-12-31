import MemryCore
import SwiftUI

struct CloudResetView: View {
    let session: any AuthSessionProtocol
    let onLink: (() -> Void)?
    var allowsSync = true
    var onVaultCreated: ((String) -> Void)?
    @Environment(\.dismiss) private var dismiss

    private enum Step {
        case checking, needsVault, options, review, code(String), confirm(String, String), waiting(String, Date), deleting, completed, canceled
    }

    @State private var step: Step = .checking
    @State private var input = ""
    @State private var busy = false
    @State private var failure: LocalizedStringKey?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Space.section) {
                    content
                    if let failure { Text(failure).accessibilityAddTraits(.isStaticText) }
                    if busy { ProgressView() }
                }
                .disabled(busy)
                .measuredColumn(Tokens.Size.form)
                .padding(.horizontal, Tokens.Space.screenInline)
                .padding(.vertical, Tokens.Space.screenBlock)
            }
            .background(Tokens.Canvas.background.color)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Back to recovery") { dismiss() }.disabled(busy)
                }
            }
            .interactiveDismissDisabled(busy)
            .task { await check() }
        }
    }

    private func heading(_ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Text(title).font(Tokens.Typography.screenTitle.font)
            Text(detail).foregroundStyle(Tokens.Text.secondary.color)
        }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case .checking:
            if failure != nil {
                Button("Check status") { Task { await check() } }.memryPrimaryAction()
            }
        case .options:
            heading("Can you open your notes on another device?", "A linked device can restore access without your recovery phrase. Try that first.")
            if let onLink {
                Button("Link from another device", action: onLink).memryPrimaryAction()
            }
            Button("Review reset options") { step = .review }.memrySecondaryAction()
        case .review:
            heading("Reset encrypted data?", "After 24 hours, all synced notes, tasks and attachments will be permanently deleted from the cloud. Linked devices will disconnect.")
            Text("Your account, subscription and local files stay. You can cancel during the 24-hour wait.")
            Button("Send verification code") { Task { await send() } }.memryPrimaryAction()
        case let .code(id):
            heading("Check your email", "Enter the six-digit reset code. It expires in 10 minutes.")
            TextField("Reset code", text: $input)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .textFieldStyle(.roundedBorder)
            Button("Continue") {
                step = .confirm(id, input)
                input = ""
            }
            .memryPrimaryAction()
            .disabled(input.count != 6 || !input.allSatisfy { $0.isASCII && $0.isNumber })
            Button("Resend code") { Task { await send() } }
        case let .confirm(id, code):
            heading("Schedule cloud deletion?", "Type RESET to confirm. Your cloud data will be deleted in 24 hours unless you cancel.")
            TextField("Type RESET to confirm", text: $input)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .textFieldStyle(.roundedBorder)
            Button("Schedule reset in 24 hours", role: .destructive) {
                Task {
                    await perform("Could not confirm the reset. Check your code or go back to check the status.") {
                        try await session.scheduleCloudReset(challengeId: id, code: code, confirmation: input)
                    }
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(input != "RESET")
            Button("Change code") {
                input = ""
                failure = nil
                step = .code(id)
            }
        case let .waiting(id, date):
            TimelineView(.periodic(from: .now, by: 1)) { context in
                if context.date < date {
                    VStack(alignment: .leading, spacing: Tokens.Space.section) {
                        heading("Reset scheduled", "Nothing has been deleted yet. You can cancel until \(date.formatted()).")
                        Text(date, style: .timer).monospacedDigit().font(Tokens.Typography.screenTitle.font)
                        Button("Cancel reset") {
                            Task {
                                await perform("Could not cancel the reset. Check the status and try again.") {
                                    try await session.cancelCloudReset(requestId: id)
                                }
                            }
                        }.memryPrimaryAction()
                    }
                } else {
                    progress
                }
            }
        case .deleting:
            progress
        case .canceled:
            heading("Reset canceled", "Your encrypted cloud data is safe. No devices were disconnected.")
            Button("Back to recovery") { dismiss() }.memryPrimaryAction()
        case .needsVault where !allowsSync, .completed where !allowsSync:
            Text("Your cloud data was reset").font(Tokens.Typography.screenTitle.font)
        case .needsVault:
            Text("Your cloud data was reset").font(Tokens.Typography.screenTitle.font)
            Button("Create new vault") {
                Task {
                    guard !busy else { return }
                    busy = true
                    defer { busy = false }
                    do {
                        let id = try await session.createFreshVault()
                        onVaultCreated?(id)
                        dismiss()
                    } catch {
                        failure = "Could not check your reset status. Reconnect or sign in again."
                    }
                }
            }.memryPrimaryAction()
        case .completed:
            heading("Your cloud data was reset", "Sign in again to create a new recovery phrase. Your local notes are still on this device.")
            Button("Start fresh") { Task { await reconnect() } }.memryPrimaryAction()
        }
    }

    @ViewBuilder private var progress: some View {
        heading("Checking cloud deletion", "Sign in again after the reset to set up sync with a new recovery phrase.")
        Button("Check status") { Task { await check() } }.memryPrimaryAction()
        if failure != nil {
            Button("Sign in again") { Task { await reconnect() } }.memrySecondaryAction()
        }
    }

    private func reconnect() async {
        await perform("Could not check your reset status. Reconnect or sign in again.") {
            _ = try await session.refresh()
            return try await session.cloudResetStatus()
        }
    }

    private func send() async {
        guard !busy else { return }
        busy = true
        failure = nil
        defer { busy = false }
        do {
            let challenge = try await session.requestCloudResetCode()
            step = .code(challenge.challengeId)
            input = ""
        } catch {
            failure = "Could not send a verification code. Wait a minute and try again."
        }
    }

    private func check() async {
        await perform("Could not check your reset status. Reconnect or sign in again.") {
            try await session.cloudResetStatus()
        }
    }

    private func perform(_ message: LocalizedStringKey, action: () async throws -> CloudResetStatus) async {
        guard !busy else { return }
        busy = true
        failure = nil
        defer { busy = false }
        do {
            let status = try await action()
            input = ""
            switch status {
            case .none:
                if case .waiting = step {
                    step = .canceled
                } else if allowsSync {
                    step = .options
                } else {
                    dismiss()
                }
            case let .scheduled(id, deleteAt):
                step = .waiting(id, Date(timeIntervalSince1970: TimeInterval(deleteAt)))
            case .deleting: step = .deleting
            case .completed: step = .completed
            case .needsVault: step = .needsVault
            }
        } catch {
            failure = message
        }
    }
}
