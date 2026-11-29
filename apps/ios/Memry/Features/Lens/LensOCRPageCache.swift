import Foundation

// Lens step 05 (#5978). Per-page Vision OCR results keyed by page id, so
// reordering or removing pages re-assembles text without running Vision again.

struct LensOCRPageCache {
    private var pagesById: [UUID: LensOCRPage] = [:]

    func contains(_ id: UUID) -> Bool { pagesById[id] != nil }
    mutating func store(_ page: LensOCRPage, for id: UUID) { pagesById[id] = page }
    mutating func remove(_ id: UUID) { pagesById.removeValue(forKey: id) }
    mutating func removeAll() { pagesById.removeAll() }

    /// Re-indexes cached results into `pages` order. Uncached pages become empty
    /// placeholders when `fillingGaps` is true and are skipped otherwise.
    func assemble(_ pages: [LensCapturedPage], fillingGaps: Bool) -> [LensOCRPage] {
        pages.enumerated().compactMap { index, page in
            if let cached = pagesById[page.id] {
                return LensOCRPage(pageIndex: index, lines: cached.lines, fullText: cached.fullText)
            }
            return fillingGaps ? LensOCRPage(pageIndex: index, lines: [], fullText: "") : nil
        }
    }
}
