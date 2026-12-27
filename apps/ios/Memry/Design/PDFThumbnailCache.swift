import Darwin
import PDFKit
import UIKit

// Shared bounded cache for asynchronously rendered first-page PDF thumbnails.
// `cached(url:size:)` is strictly in-memory with zero filesystem syscalls on
// `@MainActor`; file-identity validation (`stat`) and PDFKit rasterization run
// off `@MainActor` in `load(url:size:)` while retaining `PDFDocument` across
// `PDFPage.thumbnail(of:for:)`.

/// Clears all in-memory media and attachment caches on sign-out or vault switch.
enum VaultMediaCaches {
    static func clearAll() {
        ImageThumbnailCache.shared.removeAll()
        PDFThumbnailCache.shared.removeAll()
        InboxThumbnailMemoryCache.shared.removeAll()
        AttachmentIntegrityCache.shared.removeAll()
        TaskListOrders.clearCache()
        CodeHighlighter.clearCache()
        HugeIconCatalog.clearCache()
    }
}

/// Thread-safe, byte-bounded in-memory cache of rendered PDF first-page thumbnails.
final class PDFThumbnailCache: @unchecked Sendable {
    static let shared = PDFThumbnailCache()

    struct FileIdentity: Equatable, Sendable {
        let inode: UInt64
        let size: Int64
        let mtimeSec: Int
        let mtimeNsec: Int
    }

    private final class Entry: NSObject {
        let identity: FileIdentity
        let image: UIImage

        init(identity: FileIdentity, image: UIImage) {
            self.identity = identity
            self.image = image
        }
    }

    private let cache = NSCache<NSString, Entry>()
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

    /// Pure in-memory lookup with zero filesystem syscalls so SwiftUI `body`
    /// never invokes `stat()` on `@MainActor`.
    func cached(url: URL, size: CGSize) -> UIImage? {
        guard let key = memoryKey(url: url, size: size) else { return nil }
        return cache.object(forKey: key)?.image
    }

    /// Validates on-disk file identity and renders off `@MainActor` when cold
    /// or when the underlying PDF has been overwritten/replaced.
    func load(url: URL, size: CGSize) async -> UIImage? {
        guard !Task.isCancelled, let key = memoryKey(url: url, size: size) else { return nil }
        let task = Task.detached(priority: .userInitiated) { [self] () -> UIImage? in
            guard !Task.isCancelled else { return nil }
            guard let identityBefore = Self.fileIdentity(url: url) else {
                cache.removeObject(forKey: key)
                return nil
            }
            if let existing = cache.object(forKey: key), existing.identity == identityBefore {
                return existing.image
            }
            guard let image = render(url, size) else {
                cache.removeObject(forKey: key)
                return nil
            }
            guard !Task.isCancelled else { return nil }
            if Self.fileIdentity(url: url) == identityBefore {
                store(Entry(identity: identityBefore, image: image), forKey: key)
            } else {
                cache.removeObject(forKey: key)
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

    private func store(_ entry: Entry, forKey key: NSString) {
        let cost = entry.image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        cache.setObject(entry, forKey: key, cost: cost)
    }

    private func memoryKey(url: URL, size: CGSize) -> NSString? {
        guard size.width > 0, size.height > 0,
              size.width.isFinite, size.height.isFinite
        else { return nil }
        let w = Int(size.width.rounded())
        let h = Int(size.height.rounded())
        return "\(url.path(percentEncoded: false))#\(w)x\(h)" as NSString
    }

    private static func fileIdentity(url: URL) -> FileIdentity? {
        let path = url.path(percentEncoded: false)
        var st = stat()
        guard stat(path, &st) == 0 else { return nil }
        return FileIdentity(
            inode: st.st_ino,
            size: st.st_size,
            mtimeSec: st.st_mtimespec.tv_sec,
            mtimeNsec: st.st_mtimespec.tv_nsec
        )
    }
}
