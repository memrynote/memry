import Darwin
import ImageIO
import UIKit

// Shared ImageIO downsampling and bounded decoded-bitmap cache for local vault
// images. Decodes straight to the target display pixel size off `@MainActor`
// with EXIF orientation applied, avoiding full-resolution 12–48 MP RGBA decodes
// (45–183 MiB per image) for thumbnails, covers, and previews.

/// Pure ImageIO downsampling helpers usable from any thread.
enum ImageDownsampler {
    /// Ceiling for full-width inline previews, link hero banners, and covers.
    static let maxPreviewPixelSize = 1600
    /// Ceiling for pinch-zoomable full-screen image previews.
    static let maxZoomablePixelSize = 2048

    /// Converts a layout point size and display scale into a bounded pixel cap.
    static func pixelSize(points: CGFloat, scale: CGFloat, ceiling: Int = maxPreviewPixelSize) -> Int {
        let safeCeiling = max(ceiling, 1)
        let safeScale = scale.isFinite && scale > 0 ? scale : 1
        if points == .infinity { return safeCeiling }
        let safePoints = points.isFinite && points > 0 ? points : 1
        let raw = safePoints * safeScale
        let maxDimension = CGFloat(safeCeiling)
        if !raw.isFinite || raw >= maxDimension {
            return safeCeiling
        }
        return max(Int(ceil(raw)), 1)
    }

    /// Reads the upright pixel dimensions of encoded image bytes without decoding
    /// the pixel buffer. Swaps width and height for 90°/270° EXIF orientations.
    static func pixelDimensions(data: Data) -> (width: Int, height: Int)? {
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary) else {
            return nil
        }
        return pixelDimensions(source: source)
    }

    /// Decodes a local image file at most `maxPixelSize` pixels on its long edge.
    /// Preserves EXIF orientation, never upscales past native dimensions, and
    /// returns `nil` for missing, corrupt, or non-ImageIO files.
    static func decode(url: URL, maxPixelSize: Int) -> UIImage? {
        guard maxPixelSize > 0 else { return nil }
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, options as CFDictionary) else {
            return nil
        }
        return decode(source: source, maxPixelSize: maxPixelSize)
    }

    /// Decodes encoded image bytes at most `maxPixelSize` pixels on the long edge.
    static func decode(data: Data, maxPixelSize: Int) -> UIImage? {
        guard maxPixelSize > 0 else { return nil }
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary) else {
            return nil
        }
        return decode(source: source, maxPixelSize: maxPixelSize)
    }

    private static func decode(source: CGImageSource, maxPixelSize: Int) -> UIImage? {
        let native = rawPixelDimensions(source: source)
        if let native, max(native.width, native.height) <= maxPixelSize, native.orientation == 1 {
            let options: [CFString: Any] = [kCGImageSourceShouldCacheImmediately: true]
            guard let cgImage = CGImageSourceCreateImageAtIndex(source, 0, options as CFDictionary) else {
                return nil
            }
            return UIImage(cgImage: cgImage)
        }
        let targetMax = native.map { min(maxPixelSize, max($0.width, $0.height)) } ?? maxPixelSize
        guard targetMax > 0 else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: targetMax
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: cgImage)
    }

    private static func rawPixelDimensions(source: CGImageSource) -> (width: Int, height: Int, orientation: Int)? {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int,
              let height = props[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0
        else { return nil }
        let orientation = (props[kCGImagePropertyOrientation] as? Int) ?? 1
        return (width, height, orientation)
    }

    private static func pixelDimensions(source: CGImageSource) -> (width: Int, height: Int)? {
        guard let raw = rawPixelDimensions(source: source) else { return nil }
        // EXIF orientations 5–8 transpose width and height.
        if (5...8).contains(raw.orientation) {
            return (raw.height, raw.width)
        }
        return (raw.width, raw.height)
    }
}

/// Thread-safe, byte-bounded in-memory cache of downsampled local images.
/// `NSCache` is internally synchronized and evicts automatically under iOS
/// memory pressure.
final class ImageThumbnailCache: @unchecked Sendable {
    static let shared = ImageThumbnailCache()

    private let cache = NSCache<NSString, UIImage>()
    private let decode: @Sendable (URL, Int) -> UIImage?

    init(
        totalCostLimit: Int = 20 * 1024 * 1024,
        decode: @escaping @Sendable (URL, Int) -> UIImage? = { ImageDownsampler.decode(url: $0, maxPixelSize: $1) }
    ) {
        self.decode = decode
        cache.totalCostLimit = totalCostLimit
    }

    /// Synchronous cache lookup so previously decoded images render on the first
    /// frame without flashing a placeholder.
    func cached(url: URL, maxPixelSize: Int) -> UIImage? {
        guard let key = cacheKey(url: url, maxPixelSize: maxPixelSize) else { return nil }
        return cache.object(forKey: key)
    }

    /// Returns a cached downsampled image or decodes it off the main actor.
    func load(url: URL, maxPixelSize: Int) async -> UIImage? {
        guard !Task.isCancelled else { return nil }
        if let hit = cached(url: url, maxPixelSize: maxPixelSize) {
            return hit
        }
        let task = Task.detached(priority: .userInitiated) { [self] () -> UIImage? in
            guard !Task.isCancelled,
                  let keyBefore = cacheKey(url: url, maxPixelSize: maxPixelSize)
            else { return nil }
            guard let image = decode(url, maxPixelSize) else {
                return nil
            }
            guard !Task.isCancelled else { return nil }
            // Only cache if the file identity (inode, size, mtime) did not change mid-decode.
            if cacheKey(url: url, maxPixelSize: maxPixelSize) == keyBefore {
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

    /// Incorporates inode, file size, and mtime so an overwritten or replaced
    /// path never serves a stale decoded bitmap.
    private func cacheKey(url: URL, maxPixelSize: Int) -> NSString? {
        let path = url.path(percentEncoded: false)
        var st = stat()
        guard stat(path, &st) == 0 else { return nil }
        return "\(path)#\(maxPixelSize)#\(st.st_ino)#\(st.st_size)#\(st.st_mtimespec.tv_sec).\(st.st_mtimespec.tv_nsec)" as NSString
    }
}
