import SwiftUI
import Testing
import UIKit

@testable import Memry

// #2599 + #7841: stored icon values render as emojis, native HugeIcons,
// or fallback symbols — optionally inside the 18-swatch tinted badge —
// and never as raw stored text.

@MainActor
private func pixels(_ view: some View) -> [UInt8] {
    let renderer = ImageRenderer(content: view.font(.body).frame(width: 120, height: 40).background(Color.white))
    renderer.scale = 1
    guard let image = renderer.cgImage else { return [] }
    var bytes = [UInt8](repeating: 0, count: 120 * 40 * 4)
    bytes.withUnsafeMutableBytes { buffer in
        let context = CGContext(
            data: buffer.baseAddress, width: 120, height: 40, bitsPerComponent: 8, bytesPerRow: 120 * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        context?.draw(image, in: CGRect(x: 0, y: 0, width: 120, height: 40))
    }
    return bytes
}

@MainActor
@Suite("Stored icon values draw as icons or badges, never as raw text", .serialized)
struct StoredIconViewTests {
    @Test func a_custom_icon_draws_an_empty_box() {
        #expect(pixels(StoredIconView(value: "custom:i4D0i_NKqVZr0a9eb-6B3")) == pixels(EmptyView()))
        #expect(pixels(StoredIconView(value: "custom:i4D0i_NKqVZr0a9eb-6B3", fallback: "doc.text"))
             == pixels(EmptyView()))
    }

    @Test(arguments: ["Folder", "icon:DoesNotExistIcon"])
    func an_unrenderable_icon_draws_the_bare_fallback_with_no_badge(stored: String) {
        let drawn = pixels(StoredIconView(value: stored, fallback: "doc.text"))
        #expect(drawn == pixels(Image(systemName: "doc.text")))
        #expect(pixels(StoredIconView(value: stored)) == pixels(EmptyView()))
        #expect(pixels(StoredIconView(value: stored, fallback: "doc.text", badge: true, iconColor: "coral"))
             == pixels(Image(systemName: "doc.text")))
    }

    @Test func a_known_hugeicon_draws_natively() {
        let iconPixels = pixels(StoredIconView(value: "icon:StarIcon", fallback: "doc.text"))
        #expect(iconPixels != pixels(EmptyView()))
        #expect(iconPixels != pixels(Image(systemName: "doc.text")))
    }

    @Test func an_emoji_draws_itself_in_plain_mode() {
        #expect(pixels(StoredIconView(value: "🚀", fallback: "doc.text")) == pixels(Text("🚀")))
    }

    @Test func badge_mode_renders_tinted_badges_and_default_gray_when_nil() {
        let defaultBadge = pixels(StoredIconView(value: "icon:Book01Icon", badge: true, iconColor: nil))
        let coralBadge = pixels(StoredIconView(value: "icon:Book01Icon", badge: true, iconColor: "coral"))
        let bareFallback = pixels(StoredIconView(value: nil, fallback: "doc.text", badge: true, iconColor: "coral"))
        #expect(defaultBadge != pixels(EmptyView()))
        #expect(coralBadge != defaultBadge)
        #expect(bareFallback == pixels(Image(systemName: "doc.text")))
    }
}
