import CoreGraphics
import Foundation
import MemryCore
import PDFKit

// Bridge between PDFKit geometry/text and `MemryCore`'s cross-engine anchor
// matcher and coordinate normalizer. Pure functions so every coordinate
// round-trip and anchor match is unit-testable without a running UI.

/// Extracted selection ready to become a `CreatePdfHighlightInput`.
struct PdfSelectionDraft: Equatable, Sendable {
    let page: UInt32
    let quote: String
    let prefix: String?
    let suffix: String?
    let rects: [NormalizedRect]
}

/// Resolved highlight placement on a specific 1-based PDFKit page.
struct ResolvedPdfHighlight: Equatable, Identifiable, Sendable {
    let record: PdfHighlightRecord
    let page: UInt32
    let rects: [NormalizedRect]
    let state: AnchorState

    var id: String { record.id }
}

enum PdfAnchorBridge {
    static let uriPrefix = "memry://pdf-highlight/"
    static let contextWindowChars = 64

    static func uri(for highlightId: String) -> String {
        "\(uriPrefix)\(highlightId)"
    }

    static func parseHighlightId(from url: URL) -> String? {
        parseHighlightId(from: url.absoluteString)
    }

    static func parseHighlightId(from raw: String) -> String? {
        guard raw.hasPrefix(uriPrefix) else { return nil }
        let rest = raw.dropFirst(uriPrefix.count)
        let id = rest.split(separator: "?", maxSplits: 1).first.map(String.init) ?? ""
        let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.contains("/"),
              !trimmed.contains(where: \.isWhitespace)
        else { return nil }
        return trimmed.removingPercentEncoding ?? trimmed
    }

    /// Converts a PDFKit user-space rectangle (bottom-left origin, points) into
    /// a canonical top-left normalized `[0, 1]` rect via `MemryCore`.
    static func normalize(
        rect: CGRect,
        cropBox: CGRect,
        rotationDegrees: Int
    ) -> NormalizedRect {
        normalizePdfHighlightRect(
            rect: PdfPointRect(
                x0: Double(rect.minX),
                y0: Double(rect.minY),
                x1: Double(rect.maxX),
                y1: Double(rect.maxY)
            ),
            cropBox: PdfPointRect(
                x0: Double(cropBox.minX),
                y0: Double(cropBox.minY),
                x1: Double(cropBox.maxX),
                y1: Double(cropBox.maxY)
            ),
            rotationDeg: Int32(rotationDegrees)
        )
    }

    /// Inverse of `normalize_pdf_rect`: converts a canonical visual top-left
    /// normalized `[0, 1]` rectangle back into PDFKit page points (bottom-left
    /// origin) accounting for `/CropBox` and clockwise `/Rotate`.
    static func denormalize(
        rect: NormalizedRect,
        cropBox: CGRect,
        rotationDegrees: Int
    ) -> CGRect {
        let cropW = Double(cropBox.width)
        let cropH = Double(cropBox.height)
        guard cropW > 0, cropH > 0 else { return .zero }

        let vx0 = min(max(rect.x, 0), 1)
        let vy0 = min(max(rect.y, 0), 1)
        let vx1 = min(max(rect.x + rect.width, 0), 1)
        let vy1 = min(max(rect.y + rect.height, 0), 1)
        let corners = [(vx0, vy0), (vx1, vy0), (vx0, vy1), (vx1, vy1)]

        let rot = ((rotationDegrees % 360) + 360) % 360
        var minU = 1.0
        var maxU = 0.0
        var minV = 1.0
        var maxV = 0.0
        for (vx, vy) in corners {
            let (u, v): (Double, Double) = switch rot {
            case 90: (vy, vx)
            case 180: (1.0 - vx, vy)
            case 270: (1.0 - vy, 1.0 - vx)
            default: (vx, 1.0 - vy)
            }
            minU = min(minU, u)
            maxU = max(maxU, u)
            minV = min(minV, v)
            maxV = max(maxV, v)
        }

        let x = Double(cropBox.minX) + minU * cropW
        let y = Double(cropBox.minY) + minV * cropH
        let w = max(0, (maxU - minU) * cropW)
        let h = max(0, (maxV - minV) * cropH)
        return CGRect(x: x, y: y, width: w, height: h)
    }

    /// Extracts quote, context prefix/suffix, and normalized line rects from a
    /// live PDFKit `PDFSelection`.
    static func extractSelection(
        _ selection: PDFSelection,
        in document: PDFDocument
    ) -> PdfSelectionDraft? {
        let rawQuote = (selection.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawQuote.isEmpty else { return nil }
        guard let page = selection.pages.first else { return nil }
        let pageIndex = document.index(for: page)
        guard pageIndex != NSNotFound else { return nil }

        let cropBox = page.bounds(for: .cropBox)
        let rotation = page.rotation
        let lineSelections = selection.selectionsByLine()
            .filter { $0.pages.contains(page) }
        let lineRects: [CGRect] = lineSelections.isEmpty
            ? [selection.bounds(for: page)]
            : lineSelections.map { $0.bounds(for: page) }

        let rects = lineRects
            .filter { $0.width > 0.5 && $0.height > 0.5 }
            .map { normalize(rect: $0, cropBox: cropBox, rotationDegrees: rotation) }
            .filter { $0.width > 0 && $0.height > 0 }
        guard !rects.isEmpty else { return nil }

        let context = extractContext(for: selection, quote: rawQuote, on: page)
        return PdfSelectionDraft(
            page: UInt32(pageIndex + 1),
            quote: rawQuote,
            prefix: context.prefix,
            suffix: context.suffix,
            rects: rects
        )
    }

    /// Builds `PdfPageTextInput` slices for the core's anchor matcher from a
    /// `PDFDocument`, extracting line-level spans so matched highlights resolve
    /// exact PDFKit rects even when created on desktop pdf.js.
    static func extractPageInputs(from document: PDFDocument) -> [PdfPageTextInput] {
        var inputs: [PdfPageTextInput] = []
        inputs.reserveCapacity(document.pageCount)
        for index in 0 ..< document.pageCount {
            guard let page = document.page(at: index) else { continue }
            let text = page.string ?? ""
            let spans = extractSpans(from: page, text: text)
            inputs.append(PdfPageTextInput(page: UInt32(index + 1), text: text, spans: spans))
        }
        return inputs
    }

    /// Resolves persisted/synced highlights against a loaded `PDFDocument` via
    /// `MemryCore.matchPdfHighlightAnchor`, preserving tight sub-line character
    /// bounds for text highlights and fallback coordinates for area or scanned
    /// highlights.
    static func resolveHighlights(
        _ records: [PdfHighlightRecord],
        document: PDFDocument? = nil,
        pageInputs: [PdfPageTextInput]
    ) -> [ResolvedPdfHighlight] {
        records.filter { $0.deletedAt == nil }.map { record in
            if record.kind == .area {
                return ResolvedPdfHighlight(
                    record: record,
                    page: record.page,
                    rects: record.rects,
                    state: record.rects.isEmpty ? .unplaced : .anchored
                )
            }
            guard !pageInputs.isEmpty else {
                return ResolvedPdfHighlight(
                    record: record,
                    page: record.page,
                    rects: record.rects,
                    state: record.anchorState
                )
            }
            let query = PdfAnchorQuery(
                kind: record.kind,
                targetPage: record.page,
                quote: record.quote,
                prefix: record.prefix,
                suffix: record.suffix,
                rects: record.rects
            )
            let match = matchPdfHighlightAnchor(query: query, pages: pageInputs)
            if let best = match.best {
                let tightRects = document.flatMap {
                    matchedSelectionRects(for: best, in: $0)
                }
                let rects: [NormalizedRect]
                if let tightRects, !tightRects.isEmpty {
                    rects = tightRects
                } else if best.page == record.page, !record.rects.isEmpty {
                    rects = record.rects
                } else {
                    rects = best.rects.isEmpty ? record.rects : best.rects
                }
                return ResolvedPdfHighlight(
                    record: record,
                    page: best.page,
                    rects: rects,
                    state: match.state
                )
            }
            return ResolvedPdfHighlight(
                record: record,
                page: record.page,
                rects: record.rects,
                state: match.state
            )
        }
    }

    /// Resolves exact sub-line PDFKit selection rects for a matched scalar
    /// range (`charStart..<charEnd`) on `candidate.page`.
    private static func matchedSelectionRects(
        for candidate: PdfAnchorCandidate,
        in document: PDFDocument
    ) -> [NormalizedRect]? {
        let pageIndex = Int(candidate.page) - 1
        guard pageIndex >= 0, pageIndex < document.pageCount,
              let page = document.page(at: pageIndex),
              let pageText = page.string,
              !pageText.isEmpty
        else { return nil }

        let scalars = pageText.unicodeScalars
        let startOffset = Int(candidate.charStart)
        let endOffset = Int(candidate.charEnd)
        guard startOffset >= 0, endOffset > startOffset,
              let startIdx = scalars.index(scalars.startIndex, offsetBy: startOffset, limitedBy: scalars.endIndex),
              let endIdx = scalars.index(scalars.startIndex, offsetBy: endOffset, limitedBy: scalars.endIndex)
        else { return nil }

        let nsRange = NSRange(startIdx ..< endIdx, in: pageText)
        guard nsRange.location != NSNotFound, nsRange.length > 0,
              let selection = page.selection(for: nsRange)
        else { return nil }

        let cropBox = page.bounds(for: .cropBox)
        let rotation = page.rotation
        let lineSelections = selection.selectionsByLine().filter { $0.pages.contains(page) }
        let lineRects: [CGRect] = lineSelections.isEmpty
            ? [selection.bounds(for: page)]
            : lineSelections.map { $0.bounds(for: page) }
        let rects = lineRects
            .filter { $0.width > 0.5 && $0.height > 0.5 }
            .map { normalize(rect: $0, cropBox: cropBox, rotationDegrees: rotation) }
            .filter { $0.width > 0 && $0.height > 0 }
        return rects.isEmpty ? nil : rects
    }

    // MARK: - Helpers

    private static func extractContext(
        for selection: PDFSelection,
        quote: String,
        on page: PDFPage
    ) -> (prefix: String?, suffix: String?) {
        guard let pageText = page.string, !pageText.isEmpty else { return (nil, nil) }
        let nsText = pageText as NSString
        var range = selection.range(at: 0, on: page)
        if range.location == NSNotFound || NSMaxRange(range) > nsText.length {
            range = nsText.range(of: quote)
        }
        guard range.location != NSNotFound, NSMaxRange(range) <= nsText.length else {
            return (nil, nil)
        }
        let prefixStart = max(0, range.location - contextWindowChars)
        let prefixRange = NSRange(location: prefixStart, length: range.location - prefixStart)
        let rawPrefix = nsText.substring(with: prefixRange)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        let suffixStart = NSMaxRange(range)
        let suffixLen = min(contextWindowChars, nsText.length - suffixStart)
        let suffixRange = NSRange(location: suffixStart, length: suffixLen)
        let rawSuffix = nsText.substring(with: suffixRange)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return (
            rawPrefix.isEmpty ? nil : rawPrefix,
            rawSuffix.isEmpty ? nil : rawSuffix
        )
    }

    private static func extractSpans(from page: PDFPage, text: String) -> [PdfPageTextSpan] {
        let nsText = text as NSString
        guard nsText.length > 0 else { return [] }
        let cropBox = page.bounds(for: .cropBox)
        let rotation = page.rotation
        var spans: [PdfPageTextSpan] = []

        // Walk character scalars in word/line chunks to keep PDFKit span
        // extraction fast while preserving accurate line rects for matching.
        var scalarIndex: UInt32 = 0
        var utf16Index = 0
        let totalUTF16 = nsText.length
        while utf16Index < totalUTF16 {
            let lineRange = nsText.lineRange(for: NSRange(location: utf16Index, length: 0))
            let lineStr = nsText.substring(with: lineRange)
            let lineScalars = UInt32(lineStr.unicodeScalars.count)
            if !lineStr.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               let lineSelection = page.selection(for: lineRange) {
                for sub in lineSelection.selectionsByLine() {
                    let subBounds = sub.bounds(for: page)
                    guard subBounds.width > 0.5, subBounds.height > 0.5 else { continue }
                    let norm = normalize(rect: subBounds, cropBox: cropBox, rotationDegrees: rotation)
                    guard norm.width > 0, norm.height > 0 else { continue }
                    spans.append(
                        PdfPageTextSpan(
                            charStart: scalarIndex,
                            charEnd: scalarIndex + max(1, lineScalars),
                            rect: norm
                        )
                    )
                }
            }
            scalarIndex += lineScalars
            utf16Index = NSMaxRange(lineRange)
        }
        return spans
    }
}
