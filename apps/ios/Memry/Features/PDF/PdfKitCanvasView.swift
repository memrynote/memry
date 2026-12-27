import MemryCore
import PDFKit
import SwiftUI
import UIKit

// SwiftUI `UIViewRepresentable` bridge around `AnnotatablePDFView`.

/// Request telling the PDFKit canvas to jump to a specific page/highlight.
struct PdfJumpTarget: Equatable {
    let token: UUID
    let page: Int
    let highlightId: String?
    let rects: [NormalizedRect]

    init(page: Int, highlightId: String? = nil, rects: [NormalizedRect] = []) {
        self.token = UUID()
        self.page = page
        self.highlightId = highlightId
        self.rects = rects
    }
}

/// Tokenized in-PDF find navigation request so each match jumps once and never
/// hijacks later scrolls, highlight taps, or user text selections.
struct PdfFindTarget: Equatable {
    let token: UUID
    let selection: PDFSelection

    init(selection: PDFSelection) {
        self.token = UUID()
        self.selection = selection
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.token == rhs.token
    }
}

/// SwiftUI bridge around `AnnotatablePDFView`.
struct PdfKitCanvasView: UIViewRepresentable {
    let url: URL
    let highlights: [ResolvedPdfHighlight]
    let selectedHighlightId: String?
    let flashedHighlightId: String?
    let nightMode: Bool
    let interactive: Bool
    let jumpTarget: PdfJumpTarget?
    var findTarget: PdfFindTarget?
    var onDocumentLoaded: ((PDFDocument) -> Void)?
    var onPageChanged: ((Int, Int) -> Void)?
    var onSelectionChanged: ((PdfSelectionDraft?) -> Void)?
    var onMenuHighlightColor: ((HighlightColor) -> Void)?
    var onMenuComment: (() -> Void)?
    var onTapHighlight: ((String) -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> AnnotatablePDFView {
        let view = AnnotatablePDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.displaysPageBreaks = true
        view.pageBreakMargins = UIEdgeInsets(top: 12, left: 0, bottom: 12, right: 0)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = true
        context.coordinator.attach(to: view)
        context.coordinator.loadDocumentIfNeeded(url: url, in: view)
        context.coordinator.syncOverlays(in: view)
        return view
    }

    func updateUIView(_ view: AnnotatablePDFView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.loadDocumentIfNeeded(url: url, in: view)
        coordinator.updateNightMode(nightMode, in: view)
        coordinator.syncOverlays(in: view)
        coordinator.applyJumpIfNeeded(jumpTarget, in: view)
        coordinator.applyFindIfNeeded(findTarget, in: view)
    }

    static func dismantleUIView(_ view: AnnotatablePDFView, coordinator: Coordinator) {
        coordinator.detach()
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: PdfKitCanvasView
        private let nightModeBox = PdfNightModeBox()
        private lazy var documentDelegate = NightModePDFDocumentDelegate(nightModeBox: nightModeBox)
        private var loadedURL: URL?
        private var lastJumpToken: UUID?
        private var lastFindToken: UUID?
        private var lastOverlayKey: OverlayKey?
        private var observers: [NSObjectProtocol] = []
        private weak var pdfView: AnnotatablePDFView?

        private struct OverlayKey: Equatable {
            let highlights: [ResolvedPdfHighlight]
            let selectedId: String?
            let flashedId: String?
            let nightMode: Bool
        }

        init(parent: PdfKitCanvasView) {
            self.parent = parent
            self.nightModeBox.isNightMode = parent.nightMode
        }

        func attach(to view: AnnotatablePDFView) {
            pdfView = view
            view.onHighlightColor = { [weak self] color in
                self?.parent.onMenuHighlightColor?(color)
                self?.pdfView?.clearSelection()
            }
            view.onCommentSelection = { [weak self] in
                self?.parent.onMenuComment?()
            }
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
            tap.delegate = self
            tap.cancelsTouchesInView = false
            view.addGestureRecognizer(tap)

            let center = NotificationCenter.default
            observers.append(
                center.addObserver(forName: .PDFViewPageChanged, object: view, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.reportPage() }
                }
            )
            observers.append(
                center.addObserver(forName: .PDFViewSelectionChanged, object: view, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.reportSelection() }
                }
            )
        }

        func detach() {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
            observers.removeAll()
        }

        func loadDocumentIfNeeded(url: URL, in view: AnnotatablePDFView) {
            guard loadedURL != url else { return }
            loadedURL = url
            lastOverlayKey = nil
            nightModeBox.isNightMode = parent.nightMode
            guard let document = PDFDocument(url: url) else {
                view.document = nil
                return
            }
            document.delegate = documentDelegate
            for idx in 0 ..< document.pageCount {
                if let page = document.page(at: idx) as? NightModePDFPage {
                    page.nightModeBox = nightModeBox
                }
            }
            view.document = document
            let onLoaded = parent.onDocumentLoaded
            Task { @MainActor [weak self] in
                onLoaded?(document)
                self?.reportPage()
            }
            if let jump = parent.jumpTarget {
                applyJumpIfNeeded(jump, in: view)
            }
        }

        func updateNightMode(_ nightMode: Bool, in view: AnnotatablePDFView) {
            guard nightModeBox.isNightMode != nightMode else { return }
            nightModeBox.isNightMode = nightMode
            view.layoutDocumentView()
            redrawAllTiles(in: view)
        }

        func syncOverlays(in view: AnnotatablePDFView) {
            let key = OverlayKey(
                highlights: parent.highlights,
                selectedId: parent.selectedHighlightId,
                flashedId: parent.flashedHighlightId,
                nightMode: parent.nightMode
            )
            guard key != lastOverlayKey, let document = view.document else { return }
            lastOverlayKey = key

            // Remove only our in-memory overlay annotations; leave any existing
            // PDF annotations untouched (zero byte mutation).
            for idx in 0 ..< document.pageCount {
                guard let page = document.page(at: idx) else { continue }
                for annotation in page.annotations where annotation is PdfHighlightOverlayAnnotation {
                    page.removeAnnotation(annotation)
                }
            }

            for resolved in parent.highlights {
                let pageIndex = Int(resolved.page) - 1
                guard pageIndex >= 0, pageIndex < document.pageCount,
                      let page = document.page(at: pageIndex)
                else { continue }
                let cropBox = page.bounds(for: .cropBox)
                let rotation = page.rotation
                let emphasized = resolved.id == parent.selectedHighlightId
                    || resolved.id == parent.flashedHighlightId
                let hasComment = !(resolved.record.comment ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

                for rect in resolved.rects {
                    let pdfRect = PdfAnchorBridge.denormalize(
                        rect: rect, cropBox: cropBox, rotationDegrees: rotation
                    )
                    guard pdfRect.width > 0.5, pdfRect.height > 0.5 else { continue }
                    let overlay = PdfHighlightOverlayAnnotation(
                        bounds: pdfRect,
                        highlightId: resolved.id,
                        color: resolved.record.color,
                        kind: resolved.record.kind,
                        hasComment: hasComment,
                        isEmphasized: emphasized,
                        isNightMode: parent.nightMode
                    )
                    page.addAnnotation(overlay)
                }
            }
            redrawAllTiles(in: view)
        }

        func applyJumpIfNeeded(_ target: PdfJumpTarget?, in view: AnnotatablePDFView) {
            guard let target, target.token != lastJumpToken, let document = view.document else { return }
            let index = min(max(target.page - 1, 0), max(0, document.pageCount - 1))
            guard let page = document.page(at: index) else { return }
            lastJumpToken = target.token

            let cropBox = page.bounds(for: .cropBox)
            if let first = target.rects.first {
                let pdfRect = PdfAnchorBridge.denormalize(
                    rect: first, cropBox: cropBox, rotationDegrees: page.rotation
                )
                let targetPoint = CGPoint(x: cropBox.minX, y: min(cropBox.maxY, pdfRect.maxY + 80))
                view.go(to: PDFDestination(page: page, at: targetPoint))
            } else {
                view.go(to: page)
            }
            Task { @MainActor [weak self] in self?.reportPage() }
        }

        func applyFindIfNeeded(_ target: PdfFindTarget?, in view: AnnotatablePDFView) {
            guard let target, target.token != lastFindToken else { return }
            lastFindToken = target.token
            view.setCurrentSelection(target.selection, animate: true)
            view.go(to: target.selection)
            Task { @MainActor [weak self] in self?.reportPage() }
        }

        private func reportPage() {
            guard let view = pdfView, let document = view.document else { return }
            let pageIndex = view.currentPage.map { document.index(for: $0) } ?? 0
            let current = pageIndex == NSNotFound ? 1 : pageIndex + 1
            parent.onPageChanged?(current, document.pageCount)
        }

        private func reportSelection() {
            guard parent.interactive, let view = pdfView, let document = view.document else { return }
            guard let selection = view.currentSelection,
                  let draft = PdfAnchorBridge.extractSelection(selection, in: document)
            else {
                parent.onSelectionChanged?(nil)
                return
            }
            parent.onSelectionChanged?(draft)
        }

        @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
            guard parent.interactive, let view = pdfView else { return }
            // Do not hijack taps while the user has an active text selection.
            if let text = view.currentSelection?.string, !text.isEmpty { return }
            let point = gesture.location(in: view)
            guard let page = view.page(for: point, nearest: false) else { return }
            let pagePoint = view.convert(point, to: page)
            for annotation in page.annotations {
                guard let overlay = annotation as? PdfHighlightOverlayAnnotation else { continue }
                if overlay.bounds.insetBy(dx: -4, dy: -4).contains(pagePoint) {
                    parent.onTapHighlight?(overlay.highlightId)
                    return
                }
            }
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool { true }

        private func redrawAllTiles(in view: UIView) {
            view.setNeedsDisplay()
            invalidateLayers(view.layer)
            for sub in view.subviews { redrawAllTiles(in: sub) }
        }

        private func invalidateLayers(_ layer: CALayer) {
            if layer is CATiledLayer {
                layer.contents = nil
            }
            layer.setNeedsDisplay()
            for sublayer in layer.sublayers ?? [] {
                invalidateLayers(sublayer)
            }
        }
    }
}
