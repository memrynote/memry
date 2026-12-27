import AVKit
import MemryCore
import PDFKit
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

// Attachments in a note body: pictures with their real bytes, and files,
// audio and video that open.
//
// **A block does not name an attachment id.** It carries a `url` that desktop
// resolves as a vault-relative path, and the phone has no vault file tree, so
// the core binds the two by the basename of the signed manifest's filename
// (`research.md` §Q4). This screen only renders the four answers that bind can
// return, and the two that are not a file are drawn differently on purpose:
//
// - `remote` is ordinary content, not a failed download. Desktop refuses to
//   resolve `https:` against the vault and calls it exactly that, so a remote
//   image loads as a web resource rather than showing "missing".
// - `ambiguous` means one note holds two attachments with the same basename.
//   Desktop cannot tell them apart either — both materialise to one path and
//   one overwrites the other — so picking one risks showing the WRONG picture,
//   which is worse than showing none.
//
// **A placeholder is a statement, not a gap.** FR-045 requires a picture whose
// bytes have not arrived to show a placeholder and to become visible on
// arrival *without the note being recreated*. The views read their answer
// through a closure rather than caching it, so a re-resolve after a download
// re-renders in place.

/// A picture block.
struct NoteImageView: View {
    let url: String?
    let name: String?
    let caption: String?
    /// The width desktop last gave it, used as a ceiling rather than a size:
    /// a phone is narrower than the window that chose it.
    let previewWidth: Double?
    /// The picture's own block; `nil` for one inline in a cell or a run.
    var blockId: String?
    var resolve: ((String) -> BlockAttachment)?
    /// Detaches this attachment. `nil` when there is no session to do it
    /// with, which hides the action rather than offering one that fails.
    var remove: ((String) async -> Void)?
    var notifications: NotificationCenter = .default

    @State private var verified: (key: NoteAttachmentIntegrityKey, intactPath: String?)?
    @State private var recheckToken = 0
    @State private var decodeFailed = false

    var body: some View {
        // Pure in-memory resolution in `body`; uncached disk integrity checks
        // run off `@MainActor` via `.task(id:)`.
        let resolved = NoteAttachmentBinding.cachedOf(url, resolve)
        let pendingKey = resolved.pending.flatMap {
            NoteAttachmentIntegrityKey.make(for: $0, recheckToken: recheckToken)
        }
        let binding = resolved.binding(using: verified, pendingKey: pendingKey)
        let isChecking = pendingKey != nil && verified?.key != pendingKey
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if isChecking {
                RoundedRectangle(cornerRadius: Tokens.Radius.card)
                    .fill(Tokens.Canvas.surface.color)
                    .frame(maxWidth: previewWidth.map { CGFloat($0) } ?? .infinity)
                    .frame(height: 160)
            } else {
                picture(binding, bound: resolved.bound)
            }
            if let caption, !caption.isEmpty {
                Text(caption)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(AttachmentActions(binding: binding, blockId: blockId, readable: true, remove: remove))
        .task(id: pendingKey) {
            guard let key = pendingKey, let attachment = resolved.pending else { return }
            let intact = await AttachmentIntegrityCache.shared.verifyAsync(
                for: attachment,
                baseDirectory: AttachmentPaths.imagesDirectory
            )
            guard !Task.isCancelled else { return }
            verified = (key, intact)
        }
        .onChange(of: url) { _, _ in
            decodeFailed = false
            verified = nil
        }
        .onReceive(notifications.publisher(for: AttachmentOCRIndexer.attachmentLanded)) { _ in
            if pendingKey != nil || decodeFailed || binding.isWaiting {
                if let bound = resolved.bound {
                    AttachmentIntegrityCache.shared.invalidate(for: bound, baseDirectory: AttachmentPaths.imagesDirectory)
                }
                decodeFailed = false
                verified = nil
                recheckToken &+= 1
            }
        }
    }

    @ViewBuilder
    private func picture(_ binding: NoteAttachmentBinding, bound: CachedAttachment?) -> some View {
        switch binding {
        case let .file(path, label, _):
            LocalImage(path: path, label: label, maxWidth: previewWidth, reloadToken: recheckToken) {
                guard !decodeFailed else { return }
                decodeFailed = true
                if let bound {
                    AttachmentIntegrityCache.shared.invalidate(for: bound, baseDirectory: AttachmentPaths.imagesDirectory)
                }
                verified = nil
                recheckToken &+= 1
            }
        case let .remote(address):
            RemoteImage(address: address, label: label)
        case .waiting, .waitingFor:
            WaitingAttachment(
                id: binding.attachmentId,
                symbol: "photo",
                label: label,
                detail: String(localized: "Not downloaded yet")
            )
        case .ambiguous:
            // Named rather than guessed. The user can see which picture is
            // meant; this build cannot, and drawing the wrong one silently
            // would be worse than saying so.
            AttachmentPlaceholder(
                symbol: "questionmark.square.dashed",
                label: label,
                detail: String(localized: "Two attachments share this name")
            )
        }
    }

    private var label: String {
        if let name, !name.isEmpty { return name }
        if let url, !url.isEmpty { return NoteAttachmentBinding.basename(url) }
        return String(localized: "A picture")
    }
}

/// A file, audio or video block.
struct NoteAttachmentView: View {
    let kind: String
    let url: String?
    let name: String?
    let size: String?
    let mimeType: String?
    let caption: String?
    var blockId: String?
    var resolve: ((String) -> BlockAttachment)?
    var remove: ((String) async -> Void)?
    var notifications: NotificationCenter = .default

    @State private var previewing: URL?
    @State private var previewWidth: CGFloat = 0
    @State private var verified: (key: NoteAttachmentIntegrityKey, intactPath: String?)?
    @State private var recheckToken = 0

    var body: some View {
        let resolved = NoteAttachmentBinding.cachedOf(url, resolve)
        let pendingKey = resolved.pending.flatMap {
            NoteAttachmentIntegrityKey.make(for: $0, recheckToken: recheckToken)
        }
        let binding = resolved.binding(using: verified, pendingKey: pendingKey)
        let isChecking = pendingKey != nil && verified?.key != pendingKey
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if isChecking {
                RoundedRectangle(cornerRadius: Tokens.Radius.card)
                    .fill(Tokens.Canvas.surface.color)
                    .frame(height: 64)
            } else {
                content(binding)
            }
            if let caption, !caption.isEmpty {
                Text(caption)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .modifier(AttachmentActions(binding: binding, blockId: blockId, readable: readable(binding), remove: remove))
        .task(id: pendingKey) {
            guard let key = pendingKey, let attachment = resolved.pending else { return }
            let intact = await AttachmentIntegrityCache.shared.verifyAsync(
                for: attachment,
                baseDirectory: AttachmentPaths.imagesDirectory
            )
            guard !Task.isCancelled else { return }
            verified = (key, intact)
        }
        .onReceive(notifications.publisher(for: AttachmentOCRIndexer.attachmentLanded)) { _ in
            if pendingKey != nil || binding.isWaiting {
                if let bound = resolved.bound {
                    AttachmentIntegrityCache.shared.invalidate(for: bound, baseDirectory: AttachmentPaths.imagesDirectory)
                }
                verified = nil
                recheckToken &+= 1
            }
        }
    }

    @ViewBuilder
    private func content(_ binding: NoteAttachmentBinding) -> some View {
        switch binding {
        case let .file(path, filename, _):
            if let media {
                let type = mimeType ?? UTType(filenameExtension: (filename as NSString).pathExtension)?.preferredMIMEType
                if media == "audio" {
                    AudioCard(url: path, mimeType: type, label: label, detail: measured)
                } else {
                    MediaPlayer(url: path, mimeType: type)
                        .accessibilityLabel(spoken(String(localized: "video", comment: "Spoken attachment type")))
                }
            } else if isPDF(path) {
                // Read in place, as desktop shows it: a PDF in a note is
                // there to be read, and a card that only opens it hides the
                // one thing the reader came for. Full screen stays a tap away.
                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    PDFPreview(url: path)
                        .frame(height: PreviewMeasure.height(forWidth: previewWidth))
                        .clipShape(.rect(cornerRadius: Tokens.Radius.card))
                        .overlay(
                            RoundedRectangle(cornerRadius: Tokens.Radius.card)
                                .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                        )
                        .accessibilityLabel(spoken("PDF"))
                        .frame(maxWidth: Tokens.Size.reading)
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { previewWidth = $0 }
                    Button { previewing = path } label: {
                        Label("Open \(label)", systemImage: "arrow.up.left.and.arrow.down.right")
                            .font(Tokens.Typography.caption.font)
                    }
                    .quickLookPreview($previewing)
                }
            } else {
                Button { previewing = path } label: {
                    AttachmentCard(
                        symbol: symbol,
                        label: label,
                        detail: measured ?? String(localized: "Open", comment: "Attachment card: tap to open the file")
                    )
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(.isButton)
                .quickLookPreview($previewing)
            }
        case let .remote(address):
            LinkCardRowPublic(url: address, title: label, subtitle: measured, symbol: symbol)
        case .waiting, .waitingFor:
            WaitingAttachment(
                id: binding.attachmentId,
                symbol: symbol,
                label: label,
                detail: measured.map { String(localized: "\($0) · not downloaded yet") }
                    ?? String(localized: "Not downloaded yet")
            )
        case .ambiguous:
            AttachmentPlaceholder(
                symbol: "questionmark.square.dashed",
                label: label,
                detail: String(localized: "Two attachments share this name")
            )
        }
    }

    /// A PDF on this device: text OCR can read.
    private func readable(_ binding: NoteAttachmentBinding) -> Bool {
        guard media == nil, case let .file(path, _, _) = binding else { return false }
        return isPDF(path)
    }

    private func isPDF(_ path: URL) -> Bool {
        path.pathExtension.lowercased() == "pdf"
            || (name ?? "").lowercased().hasSuffix(".pdf")
    }

    private var media: String? { AttachmentBlock.media(kind: kind, mimeType: mimeType) }

    private func spoken(_ type: String) -> String {
        [label, type, measured].compactMap(\.self).joined(separator: ", ")
    }

    private var symbol: String {
        switch media ?? kind {
        case "audio": "waveform"
        case "video": "film"
        default: "doc"
        }
    }

    private var label: String {
        if let name, !name.isEmpty { return name }
        if let url, !url.isEmpty { return NoteAttachmentBinding.basename(url) }
        return String(localized: "A file")
    }

    /// Bytes, in the units a person uses. Absent rather than guessed when the
    /// prop carries nothing — "0 KB" would be a claim about the file.
    private var measured: String? {
        guard let size, let bytes = Int64(size), bytes > 0 else { return nil }
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// The four answers, flattened for a view to switch over.
enum NoteAttachmentBinding: Equatable {
    /// Bytes on disk: where they are, what to call them, and which attachment
    /// they belong to.
    case file(URL, String, String)
    case remote(String)
    /// Nothing here names an attachment — the references have not arrived, or
    /// no resolver was supplied. There is no id to remove.
    case waiting
    /// The reference is known and the bytes are not here yet.
    ///
    /// Separate from [`waiting`] because the id **is** known, so this one can
    /// be removed: a user who added the wrong picture should not have to wait
    /// for it to download before they can take it off the note.
    case waitingFor(String)
    case ambiguous

    /// Resolves a block url, or reports `waiting` when nothing can.
    static func of(_ url: String?, _ resolve: ((String) -> BlockAttachment)?) -> Self {
        guard let url, !url.isEmpty, let resolve else { return .waiting }
        switch resolve(url) {
        case let .remote(address):
            return .remote(address)
        case let .bound(attachment):
            // A bound attachment whose bytes are not on disk is still waiting,
            // but it knows which attachment it is waiting for.
            guard let path = attachment.intactPath else {
                return .waitingFor(attachment.attachmentId)
            }
            return .file(
                AttachmentPaths.url(for: path),
                attachment.filename ?? path,
                attachment.attachmentId
            )
        case .unknown:
            return .waiting
        case .ambiguous:
            return .ambiguous
        }
    }

    var isWaiting: Bool {
        switch self {
        case .waiting, .waitingFor: true
        default: false
        }
    }

    /// The attachment id, when this binding names exactly one.
    ///
    /// `nil` for a remote url and for an ambiguous basename: neither resolves
    /// to a single attachment, so neither can be released.
    var attachmentId: String? {
        if case let .file(_, _, id) = self { return id }
        if case let .waitingFor(id) = self { return id }
        return nil
    }

    static func basename(_ path: String) -> String {
        path.replacingOccurrences(of: "\\", with: "/")
            .split(separator: "/")
            .last
            .map(String.init) ?? path
    }
}
