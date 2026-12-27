import AVKit
import MemryCore
import os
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

    var body: some View {
        // Resolved once per pass: each resolve stats the file and parses the
        // manifest (#6670).
        let binding = NoteAttachmentBinding.of(url, resolve)
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            picture(binding)
            if let caption, !caption.isEmpty {
                Text(caption)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(AttachmentActions(binding: binding, blockId: blockId, readable: true, remove: remove))
    }

    @ViewBuilder
    private func picture(_ binding: NoteAttachmentBinding) -> some View {
        switch binding {
        case let .file(path, label, _):
            LocalImage(path: path, label: label, maxWidth: previewWidth)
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
    var pdfSourceKind: SourceKind = .attachment
    var pdfSourceId: String? = nil
    var pdfAttachmentId: String? = nil
    var pdfRemoteSize: Int64? = nil
    var pdfDownload: (() -> Void)? = nil

    @State private var previewing: URL?
    @State private var previewWidth: CGFloat = 0
    @Environment(\.pdfOwnerNoteId) private var pdfOwnerNoteId

    var body: some View {
        let binding = NoteAttachmentBinding.of(url, resolve)
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            content(binding)
            if let caption, !caption.isEmpty {
                Text(caption)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .modifier(AttachmentActions(binding: binding, blockId: blockId, readable: readable(binding), remove: remove))
    }

    @ViewBuilder
    private func content(_ binding: NoteAttachmentBinding) -> some View {
        switch binding {
        case let .file(path, filename, attachmentId):
            if let media {
                let type = mimeType ?? UTType(filenameExtension: (filename as NSString).pathExtension)?.preferredMIMEType
                if media == "audio" {
                    AudioCard(url: path, mimeType: type, label: label, detail: measured)
                } else {
                    MediaPlayer(url: path, mimeType: type)
                        .accessibilityLabel(spoken(String(localized: "video", comment: "Spoken attachment type")))
                }
            } else if isPDF(path) {
                let source = PdfHighlightSource(
                    kind: pdfSourceKind,
                    sourceId: pdfSourceId ?? attachmentId,
                    ownerNoteId: pdfSourceKind == .attachment ? pdfOwnerNoteId : nil,
                    attachmentId: attachmentId,
                    filename: filename.isEmpty ? label : filename,
                    fileURL: path,
                    remoteSize: size.flatMap(Int64.init)
                )
                EmbeddedPdfCard(source: source, previewWidth: previewWidth)
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { previewWidth = $0 }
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
            let detailText = measured.map { String(localized: "\($0) · not downloaded yet") }
                ?? String(localized: "Not downloaded yet")
            if isPDFName, let resolvedSourceId = pdfSourceId ?? pdfAttachmentId ?? binding.attachmentId {
                WaitingPdfAttachmentCard(
                    source: PdfHighlightSource(
                        kind: pdfSourceKind,
                        sourceId: resolvedSourceId,
                        ownerNoteId: pdfSourceKind == .attachment ? pdfOwnerNoteId : nil,
                        attachmentId: pdfAttachmentId ?? binding.attachmentId,
                        filename: label,
                        fileURL: nil,
                        remoteSize: pdfRemoteSize ?? size.flatMap(Int64.init)
                    ),
                    label: label,
                    detail: detailText,
                    onDownload: pdfDownload
                )
            } else {
                WaitingAttachment(
                    id: binding.attachmentId,
                    symbol: symbol,
                    label: label,
                    detail: detailText
                )
            }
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
        path.pathExtension.lowercased() == "pdf" || isPDFName
    }

    private var isPDFName: Bool {
        (name ?? "").lowercased().hasSuffix(".pdf")
            || (url ?? "").lowercased().hasSuffix(".pdf")
            || mimeType?.lowercased() == "application/pdf"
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

/// Where the core writes attachment bytes.
///
/// The row stores a path **relative** to the vault's `images/` directory,
/// because an iOS sandbox container moves between launches and an absolute
/// path stored today is a dangling path tomorrow. The absolute form is
/// rebuilt here, every time, from the container as it is now.
enum AttachmentPaths {
    /// Set by every vault open, from whichever thread runs it. Locked because
    /// two opens racing on a bare `URL?` release the old value twice (#2677).
    static var imagesDirectory: URL? {
        get { images.withLock { $0 } }
        set { images.withLock { $0 = newValue } }
    }

    private static let images = OSAllocatedUnfairLock<URL?>(initialState: nil)

    static func url(for relativePath: String) -> URL {
        let base = imagesDirectory ?? URL.temporaryDirectory
        return base.appending(path: relativePath)
    }
}

extension CachedAttachment {
    /// `localPath` when all of the file is there: on disk at the manifest's
    /// plaintext `size`. A missing or torn file reads as not downloaded, so
    /// the page asks again and the core downloads it over (#5247).
    var intactPath: String? { intactPath(under: AttachmentPaths.url(for:)) }

    func intactPath(under url: (String) -> URL) -> String? {
        guard let localPath, !localPath.isEmpty,
              let attributes = try? FileManager.default.attributesOfItem(
                  atPath: url(localPath).path(percentEncoded: false)
              ),
              attributes[.type] as? FileAttributeType == .typeRegular,
              let length = (attributes[.size] as? NSNumber)?.uint64Value
        else { return nil }
        // A row without a manifest has no size to hold the file to.
        guard let data = manifest?.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let size = (object["size"] as? NSNumber)?.uint64Value
        else { return localPath }
        return length == size ? localPath : nil
    }
}

// MARK: - the pieces
