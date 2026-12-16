import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The paperclip's and the catalog's sources: photos, videos, camera, files
/// and audio. Each ends in the composer's one upload call (N214), then the
/// attachment's block goes into the body after the caret's block, in the
/// shape desktop writes (`AttachmentBlock`). Scan document and Scan text are
/// `EditorScanSources`'.
struct EditorAttachmentSources: ViewModifier {
    @Binding var source: EditorAttachmentSource?
    let composer: NoteAttachmentComposer
    let session: EditorSession

    @State private var photo: PhotosPickerItem?

    func body(content: Content) -> some View {
        content
            // One picker of each kind, narrowed by the source: a second
            // `photosPicker` or `fileImporter` on the same view never presents.
            .photosPicker(
                isPresented: showing(.photos, .videos),
                selection: $photo,
                matching: source == .videos ? .videos : .images,
                // H.264 rather than HEVC, which desktop's player may not decode.
                preferredItemEncoding: source == .videos ? .compatible : .automatic
            )
            .onChange(of: photo) { _, picked in
                guard let picked else { return }
                photo = nil
                composer.beginReading()
                Task {
                    guard let data = try? await picked.loadTransferable(type: Data.self) else {
                        composer.endReading()
                        return
                    }
                    let type = picked.supportedContentTypes.first
                    await upload(type?.conforms(to: .movie) == true
                        ? AttachmentPayload.video(data, type: type)
                        : AttachmentPayload.picture(data, type: type))
                }
            }
            .fileImporter(
                isPresented: showing(.files, .audio),
                allowedContentTypes: source == .audio ? [.audio] : [.item]
            ) { result in
                guard case let .success(url) = result else { return }
                Task { await upload(contentsOf: url) }
            }
            .fullScreenCover(isPresented: showing(.camera)) {
                InboxCameraPicker { data in
                    Task { await upload(AttachmentPayload.picture(data, type: .jpeg)) }
                }
                .ignoresSafeArea()
            }
            .safeAreaInset(edge: .top) { progress }
            .alert(
                failureTitle,
                isPresented: Binding(
                    get: { if case .failed = composer.state { true } else { false } },
                    set: { if !$0 { composer.dismissFailure() } }
                )
            ) {
                Button("OK", role: .cancel) { composer.dismissFailure() }
            } message: {
                if case let .failed(error) = composer.state { Text(error.guidance ?? "") }
            }
    }

    /// Indeterminate on purpose: the core's upload reports no per-chunk
    /// progress, and a bar that moved on a timer would be a claim about where
    /// the bytes are.
    @ViewBuilder
    private var progress: some View {
        let text: String? = switch composer.state {
        case .reading: String(localized: "Reading the file")
        case let .uploading(name): String(localized: "Adding \(name)")
        default: nil
        }
        if let text {
            HStack(spacing: Tokens.Space.small) {
                ProgressView().controlSize(.small)
                Text(text)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    private var failureTitle: String {
        if case let .failed(error) = composer.state { return error.title }
        return ""
    }

    private func showing(_ which: EditorAttachmentSource...) -> Binding<Bool> {
        Binding(
            get: { source.map(which.contains) ?? false },
            set: { if !$0, let source, which.contains(source) { self.source = nil } }
        )
    }

    private func upload(_ payload: AttachmentPayload) async {
        await composer.attach(payload, in: session, after: nil)
    }

    private func upload(contentsOf url: URL) async {
        composer.beginReading()
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = await Task.detached(operation: { try? Data(contentsOf: url) }).value else {
            Log.sync.error("a picked file could not be read")
            composer.endReading()
            return
        }
        await upload(AttachmentPayload(
            filename: url.lastPathComponent, mimeType: NoteAttachmentComposer.mimeType(for: url), bytes: data
        ))
    }
}

/// Desktop's `generateUniqueFilename` (`apps/desktop/src/main/vault/attachments.ts`):
/// `{6-char-prefix}-{sanitized-name}{ext}`.
enum AttachmentFilename {
    private static let alphabet = Array("0123456789abcdefghijklmnopqrstuvwxyz")

    static func unique(_ original: String, prefix: String = randomPrefix()) -> String {
        let name = original as NSString
        // `path.extname`: from the last dot, unless the dot starts the name.
        let dot = name.range(of: ".", options: .backwards)
        let hasExtension = dot.location != NSNotFound && dot.location > 0
        let ext = hasExtension ? name.substring(from: dot.location) : ""
        let baseName = hasExtension ? name.substring(to: dot.location) : original
        // Spaces and parens break markdown image links, and braces would end
        // a `<!-- file:{...} -->` marker early; desktop keeps them out.
        let dashed = sanitize(baseName)
            .replacingOccurrences(of: "[\\s(){}]+", with: "-", options: .regularExpression)
            .replacingOccurrences(of: "-{2,}", with: "-", options: .regularExpression)
        var sanitized = capped(dashed)
            .replacingOccurrences(of: "^-|-$", with: "", options: .regularExpression)
        if sanitized.isEmpty { sanitized = "file" }
        return "\(prefix)-\(sanitized)\(ext)"
    }

    /// What a block shows: the name as the user knows it, spaces and any
    /// script kept, minus what would break the body's markers (`}` ends a
    /// `<!-- file:{...} -->` early, `[` `]` an image's `![caption](url)`).
    /// Nothing left: the stored name without its prefix, as desktop's
    /// `displayNameForStoredFilename` reads it.
    static func displayName(_ original: String, stored: String) -> String {
        let shown = original
            .replacingOccurrences(of: "[{}\\[\\]<>\\\\\\p{Cc}]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        if !shown.isEmpty, !shown.hasPrefix(".") { return shown }
        return stored.replacingOccurrences(of: "^[0-9a-z]{6}-", with: "", options: .regularExpression)
    }

    /// File systems cap a name at 255 bytes, and `sanitize`'s 200 characters
    /// of CJK or emoji run to 600 and more. Whole characters only, so a
    /// multi-byte one is never split.
    static let baseNameBytes = 150

    private static func capped(_ name: String) -> String {
        var bytes = 0
        return String(name.prefix { character in
            bytes += character.utf8.count
            return bytes <= baseNameBytes
        })
    }

    /// Desktop's `customAlphabet('0-9a-z', 6)`.
    static func randomPrefix() -> String {
        String((0..<6).map { _ in alphabet.randomElement() ?? "0" })
    }

    /// Desktop's vault `sanitizeFilename` (`file-ops.ts`).
    static func sanitize(_ filename: String) -> String {
        var out = filename
            .replacingOccurrences(of: "[<>:\"/\\\\|?*\\[\\]#^]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        while out.hasPrefix(".") { out = String(out.dropFirst()).trimmingCharacters(in: .whitespaces) }
        if out.isEmpty { out = "untitled" }
        return String(out.prefix(200))
    }
}
