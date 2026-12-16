//
//  NotePageShell.swift
//  Find in note, the attachments list, and the page menu's actions.
//
//  N801, N805, N808.
//

import MemryCore
import Observation
import SwiftUI
import UIKit

// MARK: - N805, the attachments on a note

/// Everything this vault knows one note references.
///
/// **An empty list is not "this note has no attachments."** It is also what a
/// note whose references have never arrived looks like, because an absent
/// `attachmentReferences` means "this sender does not know" (§14.7). The
/// screen says which of the two it is showing rather than rendering both the
/// same way.
struct NoteAttachmentsList: View {
    let attachments: [CachedAttachment]
    var remove: ((String) async -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if attachments.isEmpty {
                Text("This device does not know of any attachment on this note.")
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            } else {
                ForEach(attachments, id: \.attachmentId) { attachment in
                    HStack(spacing: Tokens.Space.small) {
                        Image(systemName: symbol(for: attachment.mimeType))
                            .foregroundStyle(Tokens.Text.secondary.color)
                        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                            Text(attachment.filename ?? String(localized: "Untitled attachment"))
                                .font(Tokens.Typography.body.font)
                                .foregroundStyle(Tokens.Text.primary.color)
                            Text(subtitle(for: attachment))
                                .font(Tokens.Typography.caption.font)
                                .foregroundStyle(Tokens.Text.secondary.color)
                        }
                        Spacer()
                        if let remove {
                            Button(role: .destructive) {
                                Task { await remove(attachment.attachmentId) }
                            } label: {
                                Image(systemName: "trash")
                            }
                            .accessibilityLabel(
                                attachment.filename.map { String(localized: "Remove \($0)") }
                                    ?? String(localized: "Remove this attachment")
                            )
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Downloaded or not, said plainly. A row with no bytes is waiting rather
    /// than broken (FR-045).
    private func subtitle(for attachment: CachedAttachment) -> String {
        guard attachment.intactPath != nil else { return String(localized: "Not downloaded yet") }
        // A size this device has not been told is **unknown**, not zero: the
        // manifest may not have arrived, and "0 bytes" would be a claim.
        guard let size = attachment.remoteSize else { return String(localized: "Downloaded") }
        return ByteCountFormatter.string(fromByteCount: size, countStyle: .file)
    }

    private func symbol(for mimeType: String?) -> String {
        guard let mimeType else { return "doc" }
        if mimeType.hasPrefix("image/") { return "photo" }
        if mimeType.hasPrefix("audio/") { return "waveform" }
        if mimeType.hasPrefix("video/") { return "film" }
        return "doc"
    }
}

/// The page menu's write actions (N808).
///
/// Its own model rather than more state on the read view, which is already
/// the longest file in the feature: rename, move and delete each need a
/// failure path, and three more `@State` flags plus three `Task` blocks would
/// have gone somewhere that is about reading a note.
@MainActor
@Observable
final class NotePageActions {
    enum Status: Equatable {
        case idle
        case working
        case failed(UserFacingError)
    }

    private let noteId: String
    private let writer: (any NotesWriting)?

    private(set) var status: Status = .idle
    /// Whether the note is in the sidebar's bookmarks (desktop's favorites).
    private(set) var isFavorite = false
    /// The note's `fullWidth` override; `nil` follows this device's width.
    private(set) var fullWidth: Bool?
    /// `true` once the note is gone, so the caller can leave the screen
    /// rather than showing a note that no longer exists.
    private(set) var deleted = false

    /// The vault's debounced sync request, asked after every action that
    /// lands. Set by `NotePageSync`.
    @ObservationIgnored var requestSync: (@MainActor () -> Void)?

    init(noteId: String, writer: (any NotesWriting)?) {
        self.noteId = noteId
        self.writer = writer
    }

    var canWrite: Bool { writer != nil }

    /// The failed action the note screen raises as an alert (#2879).
    var failure: UserFacingError? {
        guard case let .failed(error) = status, error.isUserVisible else { return nil }
        return error
    }

    /// A title that landed is announced with `titleSaved`, so every page on
    /// this note re-reads it.
    func rename(to title: String) async {
        guard let writer else { return }
        await run { try await writer.rename(id: noteId, title: title) }
        if status == .idle {
            NotificationCenter.default.post(name: NoteReadViewModel.titleSaved, object: noteId)
        }
    }

    /// `nil` is the vault root, and it travels as an explicit null so every
    /// other device does not keep the old folder (§13.4).
    func move(to folderPath: String?) async {
        guard let writer else { return }
        await run { try await writer.move(id: noteId, folderPath: folderPath) }
    }

    func delete() async {
        guard let writer else { return }
        await run { try await writer.delete(id: noteId) }
        guard status == .idle else { return }
        deleted = true
        NotesTelemetry.noteDeleted()
    }

    func loadFavorite() async {
        guard let writer else { return }
        isFavorite = (try? await writer.isBookmarked(itemType: "note", itemId: noteId)) ?? false
    }

    func toggleFavorite() async {
        guard let writer else { return }
        await run { isFavorite = try await writer.toggleBookmark(itemType: "note", itemId: noteId) }
    }

    /// Re-read on open and after each sync pass, where desktop's toggle lands.
    func loadFullWidth() async {
        guard let writer else { return }
        do {
            fullWidth = try await writer.fullWidth(id: noteId)
        } catch {
            Log.storage.error("a note's width did not read")
        }
    }

    /// Flips the page's effective width into an override, as desktop does.
    func toggleFullWidth(isFull: Bool) async {
        guard let writer else { return }
        await run {
            try await writer.setFullWidth(id: noteId, fullWidth: !isFull)
            fullWidth = !isFull
        }
    }

    /// Copies the note beside itself and returns the copy's id.
    func duplicate(title: String) async -> String? {
        guard let writer else { return nil }
        var copy: String?
        await run { copy = try await writer.duplicate(id: noteId, title: title) }
        return copy
    }

    func dismissFailure() { status = .idle }

    private func run(_ work: () async throws -> Void) async {
        status = .working
        do {
            try await work()
            status = .idle
            requestSync?()
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("a note page action did not land", .code(mapped.code))
            status = .failed(mapped)
        }
    }
}

/// Hands the vault's sync request to every model that writes from the note
/// page, so each write asks for a pass where it lands rather than in every
/// button that starts one. A write is only in the outbox until a pass pushes
/// it; one that asked for none waited for the next foreground (#2910).
///
/// `initial: true` because the action can arrive after the first render.
struct NotePageSync: ViewModifier {
    let actions: NotePageActions
    let metadata: NoteMetadataViewModel
    let reminders: NoteRemindersViewModel

    @Environment(\.requestVaultSync) private var requestVaultSync

    func body(content: Content) -> some View {
        content.onChange(of: requestVaultSync == nil, initial: true) {
            actions.requestSync = requestVaultSync
            metadata.requestSync = requestVaultSync
            reminders.requestSync = requestVaultSync
        }
    }
}

/// Where a note can be moved to (N808).
///
/// The vault root is offered as its own row rather than as an empty entry,
/// because "no folder" is a real destination and §13.4's explicit null is how
/// it travels.
struct NoteFolderPicker: View {
    let current: String?
    let choose: (String?) -> Void

    /// Every folder in the vault. Handed in rather than read here, so this
    /// view does no I/O of its own.
    var folders: [FolderSummary] = []

    var body: some View {
        NavigationStack {
            List {
                Button {
                    choose(nil)
                } label: {
                    Label("Vault root", systemImage: "tray")
                }
                .disabled(current == nil)

                ForEach(folders, id: \.path) { folder in
                    Button {
                        choose(folder.path)
                    } label: {
                        Label(folder.path, systemImage: "folder")
                    }
                    .disabled(folder.path == current)
                }
            }
            .navigationTitle("Move to folder")
        }
    }
}

// MARK: - N800, the backlinks section
