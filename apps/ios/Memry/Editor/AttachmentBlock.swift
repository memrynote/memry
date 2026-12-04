//
//  AttachmentBlock.swift
//  The block an uploaded attachment becomes in the body, in desktop's shape.
//
//  Desktop references: `use-editor-file-upload.ts` and
//  `attachment-picker-dialog.tsx` (`buildInsertedAttachmentBlock`) for the
//  props, `vault/attachments.ts` `getFileType` for image-or-file, and
//  `resolve-note-relative-url.ts` for the url: a mobile-written block names
//  its file root-relative as `attachments/<noteId>/<filename>`, which desktop
//  resolves directly and the core binds by basename (`resolve_for_block`).
//

import Foundation
import UIKit
import UniformTypeIdentifiers

/// Where an attachment's bytes come from: the paperclip menu and the
/// catalog's media rows. `scan` opens Lens (`LensFlowSheet`) and `scanText`
/// the system's camera input in the caret's block, whose text goes in at
/// the caret rather than as an attachment (`EditorSession.startCameraScan`).
enum EditorAttachmentSource: Equatable, Sendable {
    case photos
    case videos
    case camera
    case files
    case audio
    case scan
    case scanText
}

struct AttachmentBlock: Equatable {
    /// `image` or `file`.
    let kind: String
    /// Written with `SetProp` after the insert, in this order.
    let props: [Prop]

    struct Prop: Equatable {
        let name: String
        let value: String
    }

    /// Desktop's `ALLOWED_IMAGE_EXTENSIONS`: what it draws as an image block.
    static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "svg"]
    /// `DEFAULT_IMAGE_PREVIEW_WIDTH` (`packages/editor-schema/src/blocks/image-width.ts`).
    static let defaultPreviewWidth = 600

    static func isImage(filename: String) -> Bool {
        imageExtensions.contains((filename as NSString).pathExtension.lowercased())
    }

    /// `attachments/<noteId>/<filename>`, the filename percent-encoded as a
    /// path segment (desktop and the core both decode it).
    static func url(noteId: String, filename: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/?#")
        let encoded = filename.addingPercentEncoding(withAllowedCharacters: allowed) ?? filename
        return "attachments/\(noteId)/\(encoded)"
    }

    /// `audio` or `video` for a block that plays in place: BlockNote's own
    /// audio and video blocks, and a file block of an `audio/*` or `video/*`
    /// type, which is what desktop writes for both (`file-block.tsx`).
    static func media(kind: String, mimeType: String?) -> String? {
        if kind == "audio" || kind == "video" { return kind }
        guard kind == "file", let mimeType else { return nil }
        return ["audio", "video"].first { mimeType.hasPrefix("\($0)/") }
    }

    /// An image block `{url, caption, previewWidth}` for a picture desktop
    /// can draw, otherwise a file block `{url, name, size, mimeType}`.
    /// `filename` is the stored, prefixed file the url names; `name` is the one
    /// before `AttachmentFilename.unique`, which the card shows, as desktop
    /// writes `result.name || file.name` (`use-editor-file-upload.ts`).
    static func make(noteId: String, filename: String, name: String, mimeType: String, size: Int) -> AttachmentBlock {
        let url = url(noteId: noteId, filename: filename)
        let shown = AttachmentFilename.displayName(name, stored: filename)
        if isImage(filename: filename) {
            return AttachmentBlock(kind: "image", props: [
                Prop(name: "url", value: url),
                Prop(name: "caption", value: shown),
                Prop(name: "previewWidth", value: String(defaultPreviewWidth)),
            ])
        }
        return AttachmentBlock(kind: "file", props: [
            Prop(name: "url", value: url),
            Prop(name: "name", value: shown),
            Prop(name: "size", value: String(size)),
            Prop(name: "mimeType", value: mimeType),
        ])
    }
}

/// Bytes ready to upload, named and typed.
struct AttachmentPayload: Equatable {
    /// The base of the stored file, before `AttachmentFilename.unique`.
    let filename: String
    let mimeType: String
    let bytes: Data
    /// What the block shows: `filename` unless the bytes have a better name
    /// than the one stored, as a Lens scan named for its note does (#6669).
    let name: String

    init(filename: String, mimeType: String, bytes: Data, name: String? = nil) {
        self.filename = filename
        self.mimeType = mimeType
        self.bytes = bytes
        self.name = name ?? filename
    }

    /// A video from the photo library, named as a capture is. It becomes a
    /// file block, which desktop plays in place for a `video/*` type.
    static func video(_ bytes: Data, type: UTType?, at date: Date = .now) -> AttachmentPayload {
        AttachmentPayload(
            filename: NoteAttachmentComposer.capturedName("video", at: date, extension: type?.preferredFilenameExtension ?? "mov"),
            mimeType: type?.preferredMIMEType ?? "video/quicktime",
            bytes: bytes
        )
    }

    /// A picture desktop cannot draw as an image block (HEIC from the photo
    /// library, most of all) is re-encoded as JPEG, so it arrives as a picture
    /// rather than a file card. Anything that does not decode is left as is.
    static func picture(_ bytes: Data, type: UTType?, at date: Date = .now) -> AttachmentPayload {
        let ext = type?.preferredFilenameExtension?.lowercased() ?? "jpg"
        if AttachmentBlock.imageExtensions.contains(ext) {
            return AttachmentPayload(
                filename: NoteAttachmentComposer.capturedName(at: date, extension: ext),
                mimeType: type?.preferredMIMEType ?? "image/jpeg",
                bytes: bytes
            )
        }
        if let jpeg = UIImage(data: bytes)?.jpegData(compressionQuality: 0.9) {
            return AttachmentPayload(
                filename: NoteAttachmentComposer.capturedName(at: date, extension: "jpg"),
                mimeType: "image/jpeg",
                bytes: jpeg
            )
        }
        return AttachmentPayload(
            filename: NoteAttachmentComposer.capturedName(at: date, extension: ext),
            mimeType: type?.preferredMIMEType ?? "application/octet-stream",
            bytes: bytes
        )
    }

    /// Scanned pages as one compressed PDF, optionally embedding an invisible
    /// OCR text layer aligned over each page.
    static func scan(
        _ pages: [UIImage],
        ocrPages: [LensOCRPage] = [],
        at date: Date = .now
    ) -> AttachmentPayload? {
        guard let data = SearchablePDFBuilder.build(pages: pages, ocrPages: ocrPages) else {
            return nil
        }
        let filename = NoteAttachmentComposer.capturedName("scan", at: date, extension: "pdf")
        return AttachmentPayload(filename: filename, mimeType: "application/pdf", bytes: data, name: scanName(at: date))
    }

    /// `Scan 2026-12-03 at 00.59.18.pdf` in local time, the way macOS names a
    /// screenshot: what a scan's card shows when no note title names it.
    static func scanName(at date: Date, timeZone: TimeZone = .current) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = timeZone
        format.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
        return "Scan \(format.string(from: date)).pdf"
    }

    /// Scanned pages as a searchable PDF with precomputed Vision OCR results.
    static func searchableScan(
        _ pages: [UIImage],
        ocr: LensOCRDocument,
        at date: Date = .now
    ) -> AttachmentPayload? {
        scan(pages, ocrPages: ocr.pages, at: date)
    }
}
