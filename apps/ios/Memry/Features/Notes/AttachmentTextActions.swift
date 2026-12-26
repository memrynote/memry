import MemryCore
import SwiftUI
import UIKit
import VisionKit

// Lens step 06 (#5979). "Extract text below" and "Copy text" on a picture or
// PDF in a note or journal day: on-device OCR (`VisionLensOCR`) off the main
// actor, then the paragraphs go in as blocks after the attachment's block
// through the editor's session, or onto the pasteboard. Never logs the text,
// the filename or the note (Constitution II).

/// The page's text extraction, shared by its attachment views.
@MainActor
@Observable
final class AttachmentTextExtraction {
    enum Phase: Equatable {
        case reading
        case noText
        case copied
        case failed
        /// The block to put the text below was deleted meanwhile.
        case blockGone
    }

    /// PDF pages read at most: a long PDF stays a bounded wait.
    static let maxPDFPages = 30

    /// Each attachment's last outcome, by attachment id.
    private(set) var phases: [String: Phase] = [:]
    /// The editing page's session; `nil` offers Copy text only.
    @ObservationIgnored weak var session: EditorSession?
    private let recognizer: any LensTextRecognizing

    init(session: EditorSession? = nil, recognizer: any LensTextRecognizing = VisionLensOCR()) {
        self.session = session
        self.recognizer = recognizer
    }

    /// Recognizes `file` and puts its paragraphs in after `blockId`.
    func extractBelow(_ file: URL, attachmentId: String, blockId: String) async {
        guard let session, let paragraphs = await read(file, attachmentId: attachmentId) else { return }
        guard session.blocks().contains(where: { $0.id == blockId }) else {
            Log.capture.error("extracted text had no block to follow", .code("lens.extract.noBlock"))
            phases[attachmentId] = .blockGone
            return
        }
        phases[attachmentId] = nil
        session.insertScannedText(paragraphs, at: ScanTextTarget(blockId: blockId), focusing: false)
        UIAccessibility.post(notification: .announcement, argument: String(localized: "Text added below"))
    }

    func copy(_ file: URL, attachmentId: String) async {
        guard let paragraphs = await read(file, attachmentId: attachmentId) else { return }
        UIPasteboard.general.string = paragraphs.joined(separator: "\n\n")
        phases[attachmentId] = .copied
        UIAccessibility.post(notification: .announcement, argument: String(localized: "Text copied"))
    }

    func dismiss(_ attachmentId: String) {
        phases[attachmentId] = nil
    }

    /// The formatted paragraphs, or `nil` with the phase saying why not.
    private func read(_ file: URL, attachmentId: String) async -> [String]? {
        phases[attachmentId] = .reading
        do {
            let paragraphs = try await Self.paragraphs(in: file, recognizer: recognizer)
            if paragraphs.isEmpty {
                phases[attachmentId] = .noText
                UIAccessibility.post(notification: .announcement, argument: String(localized: "No text found"))
                return nil
            }
            return paragraphs
        } catch {
            Log.capture.error("attachment text could not be read", .code("lens.extract.failed"))
            phases[attachmentId] = .failed
            return nil
        }
    }

    nonisolated static func paragraphs(in file: URL, recognizer: any LensTextRecognizing) async throws -> [String] {
        let pages: [LensOCRPage]
        if file.pathExtension.lowercased() == "pdf" {
            pages = try await recognizer.recognize(pdfAt: file, maxPages: maxPDFPages)
        } else {
            let maxPixels = Int(VisionLensOCR.maxPDFRenderLongEdge)
            guard let image = await Task.detached(operation: {
                ImageDownsampler.decode(url: file, maxPixelSize: maxPixels)
            }).value else {
                throw CocoaError(.fileReadCorruptFile)
            }
            pages = [try await recognizer.recognize(image: image)]
        }
        return LensTextFormatter.format(LensOCRDocument(pages: pages).combinedText).paragraphs
    }
}

extension EnvironmentValues {
    /// The note page's text extraction; `nil` off a note page.
    @Entry var attachmentTextExtraction: AttachmentTextExtraction?
}

/// An attachment's long-press menu: its text, for a picture or PDF on this
/// device, then Remove, which only an attachment this device can name offers.
struct AttachmentActions: ViewModifier {
    let binding: NoteAttachmentBinding
    /// The block the attachment is: text goes in below it. `nil` (a
    /// picture inline in a cell or a run) offers Copy text only.
    let blockId: String?
    /// Whether the bytes are text OCR can read: a picture or a PDF.
    let readable: Bool
    let remove: ((String) async -> Void)?
    @Environment(\.attachmentTextExtraction) private var extraction

    private var file: (url: URL, id: String)? {
        guard readable, extraction != nil, case let .file(path, _, id) = binding else { return nil }
        return (path, id)
    }

    func body(content: Content) -> some View {
        let removable = remove.flatMap { remove in binding.attachmentId.map { (remove, $0) } }
        if file == nil, removable == nil {
            content
        } else {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                content.contextMenu {
                    if let file, let extraction {
                        Section {
                            if extraction.session != nil, let blockId {
                                Button("Extract text below", systemImage: "text.below.photo") {
                                    Task {
                                        await extraction.extractBelow(file.url, attachmentId: file.id, blockId: blockId)
                                    }
                                }
                            }
                            Button("Copy text", systemImage: "doc.on.doc") {
                                Task { await extraction.copy(file.url, attachmentId: file.id) }
                            }
                        }
                    }
                    if let (remove, id) = removable {
                        Button(role: .destructive) {
                            Task { await remove(id) }
                        } label: {
                            Label("Remove attachment", systemImage: "trash")
                        }
                    }
                }
                if let file, let phase = extraction?.phases[file.id] {
                    notice(phase, id: file.id)
                }
            }
        }
    }

    @ViewBuilder
    private func notice(_ phase: AttachmentTextExtraction.Phase, id: String) -> some View {
        HStack(spacing: Tokens.Space.small) {
            switch phase {
            case .reading:
                // Indeterminate: OCR reports no per-line progress.
                ProgressView().controlSize(.small)
                Text("Reading text")
            case .noText:
                Text("No text found")
            case .copied:
                Text("Text copied")
            case .failed:
                Text("The text could not be read. Try again.")
            case .blockGone:
                Text("This attachment was removed, so no text was added.")
            }
            Spacer(minLength: 0)
            if phase != .reading {
                Button("Dismiss", systemImage: "xmark") { extraction?.dismiss(id) }
                    .labelStyle(.iconOnly)
                    .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
            }
        }
        .font(Tokens.Typography.caption.font)
        .foregroundStyle(Tokens.Text.secondary.color)
        .accessibilityElement(children: .combine)
    }
}

/// A picture with Live Text: its text selectable in place where VisionKit
/// can read it (`ImageAnalysisInteraction`).
struct LiveTextImage: UIViewRepresentable {
    let image: UIImage
    let label: String

    static var isSupported: Bool { ImageAnalyzer.isSupported }

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFit
        view.isUserInteractionEnabled = true
        view.isAccessibilityElement = true
        view.accessibilityLabel = label
        view.accessibilityTraits = .image
        let interaction = ImageAnalysisInteraction()
        interaction.preferredInteractionTypes = []
        view.addInteraction(interaction)
        context.coordinator.analyze(image, into: interaction)
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {
        view.accessibilityLabel = label
        if view.image !== image {
            view.image = image
            if let interaction = view.interactions.compactMap({ $0 as? ImageAnalysisInteraction }).first {
                context.coordinator.task?.cancel()
                interaction.analysis = nil
                interaction.preferredInteractionTypes = []
                context.coordinator.analyze(image, into: interaction)
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIImageView, context: Context) -> CGSize? {
        let size = image.size
        guard size.width > 0, size.height > 0 else { return nil }
        let width = proposal.width ?? size.width
        return CGSize(width: width, height: width * size.height / size.width)
    }

    static func dismantleUIView(_ view: UIImageView, coordinator: Coordinator) {
        coordinator.task?.cancel()
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    @MainActor
    final class Coordinator {
        var task: Task<Void, Never>?

        func analyze(_ image: UIImage, into interaction: ImageAnalysisInteraction) {
            task = Task { [weak interaction] in
                let configuration = ImageAnalyzer.Configuration([.text])
                guard let analysis = try? await ImageAnalyzer().analyze(image, configuration: configuration),
                      !Task.isCancelled, let interaction
                else { return }
                interaction.analysis = analysis
                // Text only, so a long press elsewhere still opens the menu.
                interaction.preferredInteractionTypes = analysis.hasResults(for: .text) ? .automaticTextOnly : []
            }
        }
    }
}
