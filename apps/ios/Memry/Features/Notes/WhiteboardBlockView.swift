import MemryCore
import SwiftUI

// Desktop's whiteboard block (`whiteboard-block.tsx`): a `canvasId` prop
// naming a canvas record, drawn as the board's picture under its title. A tap
// opens the board in Excalidraw (`WhiteboardEditor`).
//
// **The picture is drawn natively.** Excalidraw in a web view takes about
// half a second to start, and its export is the note's plaintext as pixels,
// which may not sit in a disk cache. So the preview reads the scene and
// draws its shapes, lines and text here, every time, in memory: plain
// strokes rather than Excalidraw's hand-drawn ones, the same layout.

/// The canvas reads and writes a whiteboard needs.
protocol WhiteboardBoards: Sendable {
    /// The live canvas, or `nil` when it was deleted or has not synced yet.
    func board(_ id: String) async throws -> CanvasRecord?
    func create(title: String, ownerNoteId: String) async throws -> CanvasRecord
    func save(_ id: String, scene: String) async throws
    /// Writes `scene` only while the stored scene is still `expected`, the
    /// scene the edit was made over (#4820).
    func save(_ id: String, scene: String, expected: String) async throws -> CanvasSceneWrite
    /// The note's live canvases: its whiteboards and their conflict copies.
    func boards(ownedBy noteId: String) async throws -> [CanvasRecord]
    func setIcon(_ id: String, icon: String?, iconColor: String?) async throws -> CanvasRecord
}

extension WhiteboardBoards {
    func setIcon(_ id: String, icon: String?, iconColor: String?) async throws -> CanvasRecord {
        throw NoteMetadataWriteUnsupported()
    }
}

/// The production surface: the core's `Canvases`, over the shell's one
/// serial core queue.
struct CoreWhiteboardBoards: WhiteboardBoards {
    let vault: Vault
    let store: any SecureStore
    let executor: CoreExecutor

    /// Minted per call, as `CoreNoteTasks` does: the device key is read when
    /// the write happens.
    private func canvases() throws -> Canvases {
        try vault.canvases(store: store)
    }

    func board(_ id: String) async throws -> CanvasRecord? {
        try await executor.run { try canvases().canvas(id: id) }
    }

    func create(title: String, ownerNoteId: String) async throws -> CanvasRecord {
        let record = try await executor.run { try canvases().create(title: title, ownerNoteId: ownerNoteId, scene: nil) }
        Telemetry.shared.track(.canvasCreated, surface: .canvas, action: "created", objectType: "canvas", result: .success)
        return record
    }

    func save(_ id: String, scene: String) async throws {
        _ = try await executor.run { try canvases().setScene(id: id, scene: scene) }
    }

    func save(_ id: String, scene: String, expected: String) async throws -> CanvasSceneWrite {
        try await executor.run { try canvases().setSceneExpecting(id: id, scene: scene, expected: expected) }
    }

    func boards(ownedBy noteId: String) async throws -> [CanvasRecord] {
        try await executor.run { try canvases().list(ownerNoteId: noteId) }
    }

    func setIcon(_ id: String, icon: String?, iconColor: String?) async throws -> CanvasRecord {
        try await executor.run { try canvases().setIcon(id: id, icon: icon, iconColor: iconColor) }
    }
}

extension EnvironmentValues {
    /// `nil` where the vault has no device identity to write under.
    @Entry var whiteboards: (any WhiteboardBoards)?
}

enum WhiteboardCopy {
    static let title = String(localized: "Whiteboard")
    static let untitled = String(localized: "Untitled whiteboard")
    static let loading = String(localized: "Loading whiteboard…")
    static let noCanvas =
        String(localized: "This whiteboard has no canvas. Remove the block, or add a new one with /whiteboard.")
    static let missingTitle = String(localized: "This whiteboard is not available")
    static let missingBody =
        String(localized: "Its canvas was deleted, or has not reached this device yet. If it is still syncing, it appears here on its own.")
    static let unreadableTitle = String(localized: "This whiteboard cannot be opened here")
    static let unreadableBody =
        String(localized: "Its canvas file is missing from the vault or cannot be read on this device. Nothing was deleted.")
    static let loadFailed = String(localized: "Could not load this whiteboard. The drawing itself is untouched.")
    static let createFailed = String(localized: "Could not create the whiteboard. Nothing was added to the note.")
    static let saveFailed = String(localized: "The drawing is still on the board. Try Done again.")
    static let empty = String(localized: "Empty board. Tap to draw.")
    /// A title and its body as one message, where only one line shows.
    static let missingFull = String(localized: "\(missingTitle). \(missingBody)")
    static let unreadableFull = String(localized: "\(unreadableTitle). \(unreadableBody)")
    static let image = String(localized: "Image", comment: "Label (noun): an image on a whiteboard")

    /// Desktop's `editor.whiteboard.noteName` / `defaultName`.
    static func name(forNote title: String?) -> String {
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? Self.title : String(localized: "\(trimmed) whiteboard")
    }
}

/// What the block knows about its canvas.
enum WhiteboardBoard: Equatable {
    case loading
    case missing
    case failed
    /// The canvas is here but its scene is not an Excalidraw document.
    case unreadable(title: String?)
    case ready(title: String?, icon: String?, iconColor: String?, scene: WhiteboardScene)
}

struct WhiteboardBlockView: View {
    let canvasId: String
    /// Opens the editor. `nil` on a read-only page.
    var edit: ((WhiteboardEditRequest) -> Void)?
    /// Re-reads the canvas when it changes: a finished sync pass, a closed
    /// editor.
    var revision: Int = 0

    @Environment(\.whiteboards) private var boards
    @Environment(\.vaultSyncPasses) private var syncPasses
    @Environment(\.requestVaultSync) private var requestSync
    @State private var board: WhiteboardBoard = .loading
    @State private var pickingIcon = false

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .task(id: "\(canvasId)|\(syncPasses)|\(revision)") { await load() }
    }

    private func load() async {
        guard let boards, !canvasId.isEmpty else { return }
        do {
            guard let record = try await boards.board(canvasId) else {
                board = .missing
                return
            }
            board = WhiteboardScene(json: record.scene).map {
                .ready(title: record.title, icon: record.icon, iconColor: record.iconColor, scene: $0)
            } ?? .unreadable(title: record.title)
        } catch {
            // A sync pass restarts this `.task`; cancelled is not failed.
            if Task.isCancelled { return }
            Log.interface.error("whiteboard canvas did not load")
            board = .failed
        }
    }

    @ViewBuilder
    private var content: some View {
        if canvasId.isEmpty {
            WhiteboardNotice(title: nil, message: WhiteboardCopy.noCanvas)
        } else {
            switch board {
            case .loading:
                WhiteboardNotice(title: nil, message: WhiteboardCopy.loading)
            case .missing:
                WhiteboardNotice(title: WhiteboardCopy.missingTitle, message: WhiteboardCopy.missingBody)
            case .failed:
                WhiteboardNotice(title: nil, message: WhiteboardCopy.loadFailed)
            case let .unreadable(title):
                WhiteboardNotice(
                    title: title ?? WhiteboardCopy.unreadableTitle,
                    message: title == nil ? WhiteboardCopy.unreadableBody : WhiteboardCopy.unreadableFull
                )
            case let .ready(title, icon, iconColor, scene):
                let name = title.flatMap { $0.isEmpty ? nil : $0 } ?? WhiteboardCopy.untitled
                Group {
                    if let edit {
                        Button {
                            edit(WhiteboardEditRequest(canvasId: canvasId, title: name, ink: scene.opensAsInk))
                        } label: {
                            WhiteboardCard(title: name, icon: icon, iconColor: iconColor, scene: scene)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Opens the board to draw")
                        .contextMenu {
                            Button(String(localized: "Set icon"), systemImage: "face.smiling") {
                                pickingIcon = true
                            }
                            if icon != nil {
                                Button(String(localized: "Remove icon"), systemImage: "xmark") {
                                    Task { await updateIcon(nil, color: nil) }
                                }
                            }
                        }
                    } else {
                        WhiteboardCard(title: name, icon: icon, iconColor: iconColor, scene: scene)
                    }
                }
                .sheet(isPresented: $pickingIcon) {
                    EmojiPickerSheet(current: icon, currentColor: iconColor) { chosen, chosenColor in
                        pickingIcon = false
                        Task { await updateIcon(chosen, color: chosenColor) }
                    }
                }
            }
        }
    }

    private func updateIcon(_ icon: String?, color: String?) async {
        guard let boards else { return }
        do {
            let record = try await boards.setIcon(canvasId, icon: icon, iconColor: color)
            board = WhiteboardScene(json: record.scene).map {
                .ready(title: record.title, icon: record.icon, iconColor: record.iconColor, scene: $0)
            } ?? .unreadable(title: record.title)
            requestSync?()
        } catch {
            Log.interface.error("whiteboard icon could not be updated")
        }
    }
}

/// The board's title over its picture.
private struct WhiteboardCard: View {
    let title: String
    let icon: String?
    let iconColor: String?
    let scene: WhiteboardScene

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            HStack(spacing: Tokens.Space.tight) {
                StoredIconView(
                    value: icon,
                    fallback: "pencil.and.scribble",
                    badge: true,
                    iconColor: iconColor,
                    badgeSize: 22
                )
                Text(title)
            }
            .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .lineLimit(1)
            WhiteboardPicture(scene: scene)
        }
        .padding(.vertical, Tokens.Space.small)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Whiteboard, \(title)")
        .accessibilityValue(
            scene.elements.isEmpty
                ? String(localized: "Empty", comment: "VoiceOver: a whiteboard with no shapes")
                : String(localized: "\(scene.elements.count) shapes")
        )
        .accessibilityAddTraits(.isButton)
    }
}

/// Desktop's `WhiteboardNotice`: a board that cannot be drawn, said in the
/// frame the drawing would use.
private struct WhiteboardNotice: View {
    let title: String?
    let message: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Image(systemName: "pencil.and.scribble")
                .foregroundStyle(Tokens.Text.tertiary.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                if let title {
                    Text(title).foregroundStyle(Tokens.Text.primary.color)
                }
                Text(message).foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .font(Tokens.Typography.supporting.font)
        .padding(Tokens.Space.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: Tokens.Radius.card).strokeBorder(Tokens.Line.border.color))
        .accessibilityElement(children: .combine)
    }
}
