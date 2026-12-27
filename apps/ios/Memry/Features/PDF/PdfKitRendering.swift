import MemryCore
import PDFKit
import UIKit

// PDFKit subclasses for dark/night reading mode (Paper F6), in-memory
// highlight overlays (zero PDF byte mutation), and native iOS text selection
// menu injection (Paper F1, F3b).

/// Shared night-mode state read by `NightModePDFPage` during CoreGraphics draw.
final class PdfNightModeBox: @unchecked Sendable {
    var isNightMode: Bool

    init(isNightMode: Bool = false) {
        self.isNightMode = isNightMode
    }
}

/// `PDFPage` subclass that applies warm dark-paper inversion purely at draw
/// time when night reading mode is active, and draws our in-memory highlight
/// overlays AFTER inversion so highlight colors stay true and high-contrast
/// in both light and dark/night reading modes (Paper F6).
final class NightModePDFPage: PDFPage {
    weak var nightModeBox: PdfNightModeBox?

    override func draw(with box: PDFDisplayBox, to context: CGContext) {
        let nightMode = nightModeBox?.isNightMode == true
        context.saveGState()
        super.draw(with: box, to: context)
        if nightMode {
            let rect = bounds(for: box)
            context.clip(to: rect)
            context.setBlendMode(.difference)
            context.setFillColor(UIColor(red: 0.90, green: 0.89, blue: 0.87, alpha: 1.0).cgColor)
            context.fill(rect)
        }
        for annotation in annotations {
            guard let overlay = annotation as? PdfHighlightOverlayAnnotation else { continue }
            overlay.drawOverlay(in: context, nightMode: nightMode)
        }
        context.restoreGState()
    }
}

/// Supplies `NightModePDFPage` instances for a `PDFDocument` without mutating
/// the underlying file.
final class NightModePDFDocumentDelegate: NSObject, PDFDocumentDelegate {
    let nightModeBox: PdfNightModeBox

    init(nightModeBox: PdfNightModeBox) {
        self.nightModeBox = nightModeBox
    }

    func classForPage() -> AnyClass {
        NightModePDFPage.self
    }
}

/// In-memory highlight overlay attached to a `PDFPage` for hit-testing and
/// drawn by `NightModePDFPage` after night-mode inversion (`shouldDisplay = false`
/// prevents PDFKit from drawing a default yellow highlight before inversion).
final class PdfHighlightOverlayAnnotation: PDFAnnotation {
    let highlightId: String
    let highlightColor: HighlightColor
    let highlightKind: HighlightKind
    let hasComment: Bool
    let isEmphasized: Bool
    let isNightMode: Bool

    init(
        bounds: CGRect,
        highlightId: String,
        color: HighlightColor,
        kind: HighlightKind,
        hasComment: Bool,
        isEmphasized: Bool,
        isNightMode: Bool
    ) {
        self.highlightId = highlightId
        self.highlightColor = color
        self.highlightKind = kind
        self.hasComment = hasComment
        self.isEmphasized = isEmphasized
        self.isNightMode = isNightMode
        super.init(bounds: bounds, forType: .stamp, withProperties: nil)
        shouldDisplay = false
        shouldPrint = false
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func drawOverlay(in context: CGContext, nightMode: Bool) {
        context.saveGState()
        let rect = bounds
        let fill = highlightColor.overlayUIColor(nightMode: nightMode, emphasized: isEmphasized)
        let border = highlightColor.borderUIColor(nightMode: nightMode)
        let radius: CGFloat = highlightKind == .area ? 4 : 2
        let path = UIBezierPath(roundedRect: rect, cornerRadius: radius).cgPath

        // Light mode multiplies pastel highlight over white paper so dark text
        // stays razor-sharp; night mode uses screen/normal warm fill over dark
        // charcoal so light text stays crisp and legible (Paper F6).
        context.setBlendMode(nightMode ? .screen : .multiply)
        context.setFillColor(fill.cgColor)
        context.addPath(path)
        context.fillPath()

        if highlightKind == .area || isEmphasized {
            context.setBlendMode(.normal)
            context.setStrokeColor(border.cgColor)
            context.setLineWidth(isEmphasized ? 1.75 : 1.25)
            context.addPath(path)
            context.strokePath()
        }
        context.restoreGState()
    }
}

/// Subclass of `PDFView` that injects Highlight & Comment into the native iOS
/// touch selection menu (Paper F1, F3b) and lets users tap existing highlights.
final class AnnotatablePDFView: PDFView {
    var onHighlightColor: ((HighlightColor) -> Void)?
    var onCommentSelection: (() -> Void)?
    var onTapHighlight: ((String) -> Void)?

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == .main,
              let text = currentSelection?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty,
              onHighlightColor != nil
        else { return }

        let colorActions = HighlightColor.allPalette.map { color in
            UIAction(
                title: color.displayName,
                image: Self.swatchImage(for: color)
            ) { [weak self] _ in
                self?.onHighlightColor?(color)
            }
        }
        let highlightMenu = UIMenu(
            title: String(localized: "Highlight", comment: "PDF selection menu action"),
            image: UIImage(systemName: "highlighter"),
            children: colorActions
        )
        let commentAction = UIAction(
            title: String(localized: "Comment", comment: "PDF selection menu action"),
            image: UIImage(systemName: "text.bubble")
        ) { [weak self] _ in
            self?.onCommentSelection?()
        }
        let memryMenu = UIMenu(
            identifier: UIMenu.Identifier("com.memrynote.pdf.selection"),
            options: .displayInline,
            children: [highlightMenu, commentAction]
        )
        builder.insertSibling(memryMenu, beforeMenu: .standardEdit)
    }

    private static func swatchImage(for color: HighlightColor) -> UIImage {
        let size = CGSize(width: 14, height: 14)
        return UIGraphicsImageRenderer(size: size).image { ctx in
            color.swatchAdaptive.uiColor.setFill()
            ctx.cgContext.fillEllipse(in: CGRect(origin: .zero, size: size))
        }
    }
}
