import SwiftUI
import UIKit

// #6676. A cover runs under the status bar, which follows the app's scheme:
// dark text over a dark photo in light mode, light text over a light one in
// dark mode. The band reads how light its picture is, once per decoded
// picture, and asks for the status bar that contrasts with the strip under
// it while that strip is on screen.

/// How light a cover is, row by row, top first: the mean WCAG relative
/// luminance of each horizontal slice of the picture.
struct NoteCoverTone: Equatable, Sendable {
    let rows: [Double]
    /// The picture's size, which decides its crop; `nil` for a wash, which
    /// paints the band edge to edge.
    let imageSize: CGSize?

    private static let rowCount = 32
    private static let columnCount = 8

    /// A wash's 135° gradient: across a row at height `y` the gradient's
    /// position averages `(0.5 + y) / 2`.
    init(wash: NoteCoverWash) {
        imageSize = nil
        let from = AdaptiveColor.RGB(hex: wash.stops.from)
        let to = AdaptiveColor.RGB(hex: wash.stops.to)
        rows = (0 ..< Self.rowCount).map { row in
            let position = (0.5 + (Double(row) + 0.5) / Double(Self.rowCount)) / 2
            return AdaptiveColor.RGB(
                red: from.red + (to.red - from.red) * position,
                green: from.green + (to.green - from.green) * position,
                blue: from.blue + (to.blue - from.blue) * position
            ).relativeLuminance
        }
    }

    /// Shrinks the picture to a few pixels, upright, and averages each row.
    /// `size` is the picture's own size, which decides its crop; `nil` reads
    /// the rows as spanning the band, for a remote picture whose size
    /// AsyncImage keeps to itself. `nil` when the picture cannot be drawn.
    init?(image: UIImage, size imageSize: CGSize?) {
        let size = CGSize(width: Self.columnCount, height: Self.rowCount)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let cgImage = small.cgImage,
              let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { return nil }
        let width = Self.columnCount
        let height = Self.rowCount
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return false }
            context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        self.imageSize = imageSize
        // A bitmap context's memory starts at the picture's top row.
        rows = (0 ..< height).map { row in
            let sum = (0 ..< width).reduce(0.0) { total, column in
                let pixel = (row * width + column) * 4
                return total + AdaptiveColor.RGB(
                    red: Double(pixels[pixel]) / 255,
                    green: Double(pixels[pixel + 1]) / 255,
                    blue: Double(pixels[pixel + 2]) / 255
                ).relativeLuminance
            }
            return sum / Double(width)
        }
    }

    /// The mean luminance of the band's top `strip` points, with the picture
    /// filling `band` and cropped at `focus` as `NoteCoverImage` crops it.
    func luminance(strip: CGFloat, band: CGSize, focus: Int) -> Double {
        guard !rows.isEmpty, band.width > 0, band.height > 0 else { return 0 }
        var drawnHeight = band.height
        if let imageSize, imageSize.width > 0, imageSize.height > 0 {
            let scale = max(band.width / imageSize.width, band.height / imageSize.height)
            drawnHeight = imageSize.height * scale
        }
        let above = (drawnHeight - band.height) * CGFloat(focus) / 100
        let top = Double(above / drawnHeight)
        let bottom = Double(min(above + strip, above + band.height) / drawnHeight)
        let count = Double(rows.count)
        let first = min(Int(top * count), rows.count - 1)
        let last = max(first, min(Int((bottom * count).rounded(.up)), rows.count) - 1)
        let slice = rows[first ... last]
        return slice.reduce(0, +) / Double(slice.count)
    }

    /// The status bar's scheme over the cover, or `nil` for the scheme's own:
    /// no cover, the cover scrolled out from under the bar, or a cover whose
    /// tone already suits the scheme. Light text (`.dark`) wins where it
    /// contrasts more with the strip than dark text does.
    static func statusBar(luminance: Double?, underStatusBar: Bool, scheme: ColorScheme) -> ColorScheme? {
        guard let luminance, underStatusBar else { return nil }
        // WCAG 2.1 contrast of white (luminance 1) and of black (0) on the strip.
        let lightText = 1.05 / (luminance + 0.05)
        let darkText = (luminance + 0.05) / 0.05
        let wanted: ColorScheme = lightText > darkText ? .dark : .light
        return wanted == scheme ? nil : wanted
    }
}

/// The tone of what a band shows, with the focus its crop sits at.
struct NoteCoverToneSample: Equatable, Sendable {
    let tone: NoteCoverTone
    let focus: Int

    /// A wash reads as its gradient and a local picture as its rows once read.
    /// A remote picture reads as the seed wash until its rows are read, since
    /// the band shows that wash while it downloads or after it fails.
    static func of(
        kind: NoteCoverValue.Kind,
        picture: NoteCoverPicture,
        pictureTone: NoteCoverTone?,
        focus: Int,
        noteId: String
    ) -> NoteCoverToneSample? {
        let seed = NoteCoverToneSample(tone: NoteCoverTone(wash: .forSeed(noteId)), focus: 0)
        return switch (kind, picture) {
        case (.wash(let wash), _): NoteCoverToneSample(tone: NoteCoverTone(wash: wash), focus: 0)
        case (.image, .image): pictureTone.map { NoteCoverToneSample(tone: $0, focus: focus) }
        case (.image, .remote): pictureTone.map { NoteCoverToneSample(tone: $0, focus: 0) } ?? seed
        default: seed
        }
    }
}

/// The page's cover band as NoteCoverSection measures it, in global points.
struct NoteCoverBandFrame: Equatable {
    let size: CGSize
    let maxY: CGFloat
    /// The top safe-area inset of the band's window.
    let statusBarHeight: CGFloat

    var underStatusBar: Bool { maxY > statusBarHeight }
}
