import Darwin
import PDFKit
import UIKit

// Shared bounded cache for asynchronously rendered first-page PDF thumbnails.
// Renders off `@MainActor` while explicitly retaining `PDFDocument` across
// `PDFPage.thumbnail(of:for:)` so PDFKit never draws a page whose document has
// already been released.

/// Thread-safe, byte-bounded in-memory cache of rendered PDF first-page thumbnails.
final class PDFThumbnailCache: @unchecked Sendable {
    static let shared = PDFThumbnailCache()

    private let cache = NSCache<NSString, UIImage>()
    private let render: @Sendable (URL, CGSize) -> UIImage?

    init(
        totalCostLimit: Int = 16 * 1024 * 1024,
        render: @escaping @Sendable (URL, CGSize) -> UIImage? = { PDFThumbnailCache.renderFirstPage(url: $0, size: $1) }
    ) {
        self.render = render
        cache.totalCostLimit = totalCostLimit
    }

    /// Renders page 0 of a local PDF at `size` while keeping `PDFDocument` alive
    /// for the full duration of the draw call.
    static func renderFirstPage(url: URL, size: CGSize) -> UIImage? {
        guard size.width > 0, size.height > 0,
              size.width.isFinite, size.height.isFinite,
              let document = PDFDocument(url: url),
              let page = document.page(at: 0)
        else { return nil }
        return withExtendedLifetime(document) {
            page.thumbnail(of: size, for: .mediaBox)
        }
    }

    /// Synchronous cache lookup so previously rendered PDF previews appear
    /// without flashing a placeholder.
    func cached(url: URL, size: CGSize) -> UIImage? {
        guard let key = cacheKey(url: url, size: size) else { return nil }
        return cache.object(forKey: key)
    }

    /// Returns a cached PDF thumbnail or renders it off `@MainActor`.
    func load(url: URL, size: CGSize) async -> UIImage? {
        guard !Task.isCancelled else { return nil }
        if let hit = cached(url: url, size: size) {
            return hit
        }
        let task = Task.detached(priority: .userInitiated) { [self] () -> UIImage? in
            guard !Task.isCancelled,
                  let keyBefore = cacheKey(url: url, size: size)
            else { return nil }
            guard let image = render(url, size) else {
                return nil
            }
            guard !Task.isCancelled else { return nil }
            if cacheKey(url: url, size: size) == keyBefore {
                store(image, forKey: keyBefore)
            }
            return image
        }
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    func removeAll() {
        cache.removeAllObjects()
    }

    private func store(_ image: UIImage, forKey key: NSString) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        cache.setObject(image, forKey: key, cost: cost)
    }

    /// Incorporates inode, file size, and mtime so an overwritten PDF never
    /// serves a stale thumbnail.
    private func cacheKey(url: URL, size: CGSize) -> NSString? {
        guard size.width > 0, size.height > 0,
              size.width.isFinite, size.height.isFinite
        else { return nil }
        let path = url.path(percentEncoded: false)
        var st = stat()
        guard stat(path, &st) == 0 else { return nil }
        let w = Int(size.width.rounded())
        let h = Int(size.height.rounded())
        return "\(path)#\(w)x\(h)#\(st.st_ino)#\(st.st_size)#\(st.st_mtimespec.tv_sec).\(st.st_mtimespec.tv_nsec)" as NSString
    }
}
