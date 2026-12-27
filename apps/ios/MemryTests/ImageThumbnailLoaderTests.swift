import CoreGraphics
import Foundation
import ImageIO
import os
import Testing
import UIKit
import UniformTypeIdentifiers

@testable import Memry

@Suite("Image thumbnail downsampling")
struct ImageThumbnailLoaderTests {
    @Test("4000x3000 photo for 44pt @3x thumbnail decodes to <= 132px and <= 75 KiB")
    func downsamples12MPPhotoTo44pt3xThumbnail() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("photo_12mp.jpg")
        try writeJPEG(makePatternImage(width: 4000, height: 3000), to: url)

        let maxPixels = ImageDownsampler.pixelSize(points: Tokens.Size.minimumHitArea, scale: 3)
        #expect(maxPixels == 132)

        let image = try #require(ImageDownsampler.decode(url: url, maxPixelSize: maxPixels))
        let cgImage = try #require(image.cgImage)
        let bitmapBytes = cgImage.bytesPerRow * cgImage.height

        #expect(max(cgImage.width, cgImage.height) <= 132)
        #expect(bitmapBytes <= 75 * 1024, "decoded bitmap was \(bitmapBytes) bytes")
        let aspect = Double(cgImage.width) / Double(cgImage.height)
        #expect(abs(aspect - (4000.0 / 3000.0)) < 0.02)
    }

    @Test("8000x6000 48 MP photo stays bounded for thumbnail and cover previews")
    func downsamples48MPPhotoToBoundedPreview() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("photo_48mp.jpg")
        try writeJPEG(makePatternImage(width: 8000, height: 6000), to: url)

        let thumb = try #require(ImageDownsampler.decode(url: url, maxPixelSize: 132))
        let thumbCG = try #require(thumb.cgImage)
        #expect(max(thumbCG.width, thumbCG.height) <= 132)
        #expect(thumbCG.bytesPerRow * thumbCG.height <= 75 * 1024)

        let preview = try #require(
            ImageDownsampler.decode(url: url, maxPixelSize: ImageDownsampler.maxPreviewPixelSize)
        )
        let previewCG = try #require(preview.cgImage)
        #expect(max(previewCG.width, previewCG.height) <= ImageDownsampler.maxPreviewPixelSize)
        #expect(previewCG.bytesPerRow * previewCG.height <= 8 * 1024 * 1024)
    }

    @Test("EXIF orientation 6 and 8 are applied to thumbnails and dimension metadata")
    func preservesExifOrientation6And8() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let raw = makePatternImage(width: 4000, height: 3000)

        // Orientation 6 (90° CW): landscape 4000x3000 becomes portrait 3000x4000;
        // top red band moves to the right edge.
        let rot6URL = dir.appendingPathComponent("rot6.jpg")
        try writeJPEG(raw, to: rot6URL, orientation: 6)
        let rot6 = try #require(ImageDownsampler.decode(url: rot6URL, maxPixelSize: 132))
        let rot6CG = try #require(rot6.cgImage)
        #expect(rot6.imageOrientation == .up)
        #expect(rot6CG.height > rot6CG.width)
        #expect(rot6CG.height <= 132)
        let right6 = sampleRGB(rot6CG, x: rot6CG.width - 5, y: rot6CG.height / 2)
        let left6 = sampleRGB(rot6CG, x: 5, y: rot6CG.height / 2)
        #expect(right6.r > 180 && right6.g < 70 && right6.b < 70)
        #expect(!(left6.r > 180 && left6.g < 70 && left6.b < 70))

        let rot6Dims = try #require(ImageDownsampler.pixelDimensions(data: Data(contentsOf: rot6URL)))
        #expect(rot6Dims.width == 3000 && rot6Dims.height == 4000)

        // Orientation 8 (90° CCW): landscape 4000x3000 becomes portrait 3000x4000;
        // top red band moves to the left edge.
        let rot8URL = dir.appendingPathComponent("rot8.jpg")
        try writeJPEG(raw, to: rot8URL, orientation: 8)
        let rot8 = try #require(ImageDownsampler.decode(url: rot8URL, maxPixelSize: 132))
        let rot8CG = try #require(rot8.cgImage)
        #expect(rot8.imageOrientation == .up)
        #expect(rot8CG.height > rot8CG.width)
        #expect(rot8CG.height <= 132)
        let left8 = sampleRGB(rot8CG, x: 5, y: rot8CG.height / 2)
        let right8 = sampleRGB(rot8CG, x: rot8CG.width - 5, y: rot8CG.height / 2)
        #expect(left8.r > 180 && left8.g < 70 && left8.b < 70)
        #expect(!(right8.r > 180 && right8.g < 70 && right8.b < 70))

        let rot8Dims = try #require(ImageDownsampler.pixelDimensions(data: Data(contentsOf: rot8URL)))
        #expect(rot8Dims.width == 3000 && rot8Dims.height == 4000)
    }

    @Test("small images are never upscaled past native dimensions")
    func doesNotUpscaleSmallImage() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("small.png")
        try writePNG(makePatternImage(width: 64, height: 48), to: url)

        for target in [132, ImageDownsampler.maxPreviewPixelSize] {
            let image = try #require(ImageDownsampler.decode(url: url, maxPixelSize: target))
            let cgImage = try #require(image.cgImage)
            #expect(cgImage.width == 64 && cgImage.height == 48)
        }
    }

    @Test("corrupt, empty, missing, and zero-size requests return nil cleanly")
    func returnsNilForInvalidInputs() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let corrupt = dir.appendingPathComponent("corrupt.jpg")
        try Data("not-an-image".utf8).write(to: corrupt)
        #expect(ImageDownsampler.decode(url: corrupt, maxPixelSize: 132) == nil)

        let empty = dir.appendingPathComponent("empty.jpg")
        try Data().write(to: empty)
        #expect(ImageDownsampler.decode(url: empty, maxPixelSize: 132) == nil)

        let missing = dir.appendingPathComponent("missing.jpg")
        #expect(ImageDownsampler.decode(url: missing, maxPixelSize: 132) == nil)

        let valid = dir.appendingPathComponent("valid.png")
        try writePNG(makePatternImage(width: 64, height: 64), to: valid)
        #expect(ImageDownsampler.decode(url: valid, maxPixelSize: 0) == nil)
        #expect(ImageDownsampler.decode(url: valid, maxPixelSize: -16) == nil)
    }

    @Test("cache hits reuse decoded thumbnails and invalidate when file bytes change")
    func cacheHitsAndInvalidatesOnOverwrite() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("cached.png")
        try writePNG(makePatternImage(width: 400, height: 300), to: url)

        let cache = ImageThumbnailCache(totalCostLimit: 4 * 1024 * 1024)
        #expect(cache.cached(url: url, maxPixelSize: 132) == nil)

        let first = try #require(await cache.load(url: url, maxPixelSize: 132))
        let hit = try #require(cache.cached(url: url, maxPixelSize: 132))
        #expect(first === hit)
        #expect(try #require(hit.cgImage).width == 132)

        // Overwrite with a smaller square image so file size changes.
        try writePNG(makePatternImage(width: 64, height: 64), to: url)
        #expect(cache.cached(url: url, maxPixelSize: 132) == nil)

        let second = try #require(await cache.load(url: url, maxPixelSize: 132))
        let secondCG = try #require(second.cgImage)
        #expect(secondCG.width == 64 && secondCG.height == 64)
    }

    @Test("pixelSize and LensImageImport clamp extreme and invalid values without overflow")
    func pixelSizeBounds() throws {
        #expect(ImageDownsampler.pixelSize(points: 44, scale: 3) == 132)
        #expect(ImageDownsampler.pixelSize(points: 44, scale: 2) == 88)
        #expect(ImageDownsampler.pixelSize(points: 720, scale: 3) == ImageDownsampler.maxPreviewPixelSize)
        #expect(ImageDownsampler.pixelSize(points: .greatestFiniteMagnitude, scale: 3) == ImageDownsampler.maxPreviewPixelSize)
        #expect(ImageDownsampler.pixelSize(points: 1e200, scale: 1e200) == ImageDownsampler.maxPreviewPixelSize)
        #expect(ImageDownsampler.pixelSize(points: .infinity, scale: 3) == ImageDownsampler.maxPreviewPixelSize)
        #expect(ImageDownsampler.pixelSize(points: 0, scale: 3) == 3)
        #expect(ImageDownsampler.pixelSize(points: -50, scale: 3) == 3)
        #expect(ImageDownsampler.pixelSize(points: .nan, scale: .nan) == 1)

        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("lens-small.png")
        try writePNG(makePatternImage(width: 64, height: 64), to: url)
        let data = try Data(contentsOf: url)

        let extreme = try #require(LensImageImport.downsample(data, maxLongEdge: .greatestFiniteMagnitude))
        #expect(try #require(extreme.cgImage).width == 64)
        #expect(LensImageImport.downsample(data, maxLongEdge: 0) == nil)
        #expect(LensImageImport.downsample(data, maxLongEdge: -10) == nil)
        #expect(LensImageImport.downsample(data, maxLongEdge: .nan) == nil)
    }

    @Test("LocalImage falls back to reading width when synced previewWidth is non-positive or non-finite")
    func localImageNonPositivePreviewWidth() {
        let readingMax = ImageDownsampler.pixelSize(points: Tokens.Size.reading, scale: 3)
        #expect(LocalImage.targetPixelSize(maxWidth: nil, displayScale: 3) == readingMax)
        #expect(LocalImage.targetPixelSize(maxWidth: 0, displayScale: 3) == readingMax)
        #expect(LocalImage.targetPixelSize(maxWidth: -120, displayScale: 3) == readingMax)
        #expect(LocalImage.targetPixelSize(maxWidth: .nan, displayScale: 3) == readingMax)
        #expect(LocalImage.targetPixelSize(maxWidth: .infinity, displayScale: 3) == readingMax)
        #expect(LocalImage.targetPixelSize(maxWidth: 200, displayScale: 3) == 600)
    }

    @Test("replacing a file mid-decode never poisons the cache for the new file")
    func midDecodeReplacementDoesNotPoisonCache() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("swapped.png")
        try writePNG(makePatternImage(width: 200, height: 150), to: url)

        let replacement = dir.appendingPathComponent("replacement.png")
        try writePNG(makePatternImage(width: 64, height: 64), to: replacement)

        let swapped = OSAllocatedUnfairLock(initialState: false)
        let cache = ImageThumbnailCache(totalCostLimit: 4 * 1024 * 1024) { targetURL, maxPixels in
            let image = ImageDownsampler.decode(url: targetURL, maxPixelSize: maxPixels)
            let shouldSwap = swapped.withLock { done -> Bool in
                if done { return false }
                done = true
                return true
            }
            if shouldSwap {
                // Atomically swap in a brand-new inode and dimensions before load() stores.
                _ = try? FileManager.default.replaceItemAt(targetURL, withItemAt: replacement)
            }
            return image
        }

        _ = await cache.load(url: url, maxPixelSize: 132)
        // New file must NOT receive the stale 132x99 decoded bitmap under its cache key.
        #expect(cache.cached(url: url, maxPixelSize: 132) == nil)

        let fresh = try #require(await cache.load(url: url, maxPixelSize: 132))
        let freshCG = try #require(fresh.cgImage)
        #expect(freshCG.width == 64 && freshCG.height == 64)
        #expect(cache.cached(url: url, maxPixelSize: 132) === fresh)
    }

    @Test("a load cancelled mid-decode returns nil and does not populate the cache")
    func cancelledLoadDoesNotPopulateCache() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("cancel.png")
        try writePNG(makePatternImage(width: 200, height: 150), to: url)

        let decoded = OSAllocatedUnfairLock(initialState: false)
        let cache = ImageThumbnailCache(totalCostLimit: 4 * 1024 * 1024) { targetURL, maxPixels in
            let image = ImageDownsampler.decode(url: targetURL, maxPixelSize: maxPixels)
            decoded.withLock { $0 = true }
            // Cancel synchronously inside decode so this test never blocks the
            // Swift cooperative thread pool or races on a wall-clock timeout.
            withUnsafeCurrentTask { $0?.cancel() }
            return image
        }

        let result = await cache.load(url: url, maxPixelSize: 132)
        #expect(decoded.withLock { $0 })
        #expect(result == nil)
        #expect(cache.cached(url: url, maxPixelSize: 132) == nil)
    }

    @Test("a pre-cancelled load skips decoding and leaves the cache empty")
    func preCancelledLoadSkipsDecodeAndCache() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("precancel.png")
        try writePNG(makePatternImage(width: 200, height: 150), to: url)

        let decoded = OSAllocatedUnfairLock(initialState: false)
        let cache = ImageThumbnailCache(totalCostLimit: 4 * 1024 * 1024) { targetURL, maxPixels in
            decoded.withLock { $0 = true }
            return ImageDownsampler.decode(url: targetURL, maxPixelSize: maxPixels)
        }

        let result = await Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await cache.load(url: url, maxPixelSize: 132)
        }.value
        #expect(!decoded.withLock { $0 })
        #expect(result == nil)
        #expect(cache.cached(url: url, maxPixelSize: 132) == nil)
    }

    // MARK: - Helpers

    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-thumb-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// Generates an RGBA image with a vivid red top quarter so EXIF rotation is observable.
    private func makePatternImage(width: Int, height: Int) -> CGImage {
        let bytesPerRow = width * 4
        var pixels = [UInt8](repeating: 0, count: bytesPerRow * height)
        let topBand = max(1, height / 4)
        for y in 0..<height {
            let row = y * bytesPerRow
            let isTop = y < topBand
            for x in 0..<width {
                let p = row + x * 4
                pixels[p] = isTop ? 220 : 40
                pixels[p + 1] = isTop ? 30 : 140
                pixels[p + 2] = isTop ? 30 : 210
                pixels[p + 3] = 255
            }
        }
        let space = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(
            data: &pixels,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        return ctx.makeImage()!
    }

    private func writeJPEG(_ image: CGImage, to url: URL, orientation: Int? = nil) throws {
        let dest = try #require(
            CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
        )
        var props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.85]
        if let orientation { props[kCGImagePropertyOrientation] = orientation }
        CGImageDestinationAddImage(dest, image, props as CFDictionary)
        #expect(CGImageDestinationFinalize(dest))
    }

    private func writePNG(_ image: CGImage, to url: URL) throws {
        let dest = try #require(
            CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
        )
        CGImageDestinationAddImage(dest, image, nil)
        #expect(CGImageDestinationFinalize(dest))
    }

    private func sampleRGB(_ image: CGImage, x: Int, y: Int) -> (r: UInt8, g: UInt8, b: UInt8) {
        var pixel = [UInt8](repeating: 0, count: 4)
        let space = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(
            data: &pixel,
            width: 1,
            height: 1,
            bitsPerComponent: 8,
            bytesPerRow: 4,
            space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.draw(image, in: CGRect(x: -x, y: -(image.height - 1 - y), width: image.width, height: image.height))
        return (pixel[0], pixel[1], pixel[2])
    }
}
