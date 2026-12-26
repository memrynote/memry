import MemryCore
import SwiftUI
import UIKit

// The five canonical PDF highlight colors from Paper A4, F2, F6, H0/H2.
//
// Each color provides:
// - `swatch`: solid pill/dot color for menus, cards, and filters.
// - `lightOverlay` / `darkOverlay`: translucent fills calibrated for light
//   paper and dark/night reading mode so underlying PDF text stays legible.
// - `border`: crisp accent for area highlights, citation bars, and jump flash.

extension HighlightColor {
    static let allPalette: [HighlightColor] = [.yellow, .green, .blue, .rose, .lavender]

    var displayName: String {
        switch self {
        case .yellow: String(localized: "Yellow", comment: "PDF highlight color")
        case .green: String(localized: "Green", comment: "PDF highlight color")
        case .blue: String(localized: "Blue", comment: "PDF highlight color")
        case .rose: String(localized: "Rose", comment: "PDF highlight color")
        case .lavender: String(localized: "Lavender", comment: "PDF highlight color")
        }
    }

    var swatchAdaptive: AdaptiveColor {
        switch self {
        case .yellow: AdaptiveColor(light: 0xF3_CE_58, dark: 0xD9_B4_4A)
        case .green: AdaptiveColor(light: 0x9C_D4_A8, dark: 0x6F_B3_82)
        case .blue: AdaptiveColor(light: 0x98_C6_EC, dark: 0x6A_A6_D8)
        case .rose: AdaptiveColor(light: 0xE8_A4_B0, dark: 0xD4_7D_8E)
        case .lavender: AdaptiveColor(light: 0xC4_B2_EA, dark: 0xA6_8E_DA)
        }
    }

    var borderAdaptive: AdaptiveColor {
        switch self {
        case .yellow: AdaptiveColor(light: 0xD4_A4_22, dark: 0xE8_C4_5A)
        case .green: AdaptiveColor(light: 0x4E_99_62, dark: 0x7A_C7_8E)
        case .blue: AdaptiveColor(light: 0x4A_8D_C6, dark: 0x78_B5_E8)
        case .rose: AdaptiveColor(light: 0xC7_62_74, dark: 0xE6_88_99)
        case .lavender: AdaptiveColor(light: 0x86_6E_C4, dark: 0xB8_A2_EC)
        }
    }

    var swatchColor: Color { swatchAdaptive.color }
    var borderColor: Color { borderAdaptive.color }

    /// Translucent overlay fill for PDFKit page rendering.
    /// Light mode uses multiply-friendly pastel; night reading mode uses a
    /// luminous warm tint over dark paper so light text stays crisp (Paper F6).
    func overlayUIColor(nightMode: Bool, emphasized: Bool) -> UIColor {
        if nightMode {
            let alpha: CGFloat = emphasized ? 0.44 : 0.30
            return borderAdaptive.dark.uiColor.withAlphaComponent(alpha)
        }
        let alpha: CGFloat = emphasized ? 0.56 : 0.38
        return swatchAdaptive.light.uiColor.withAlphaComponent(alpha)
    }

    func borderUIColor(nightMode: Bool) -> UIColor {
        nightMode ? borderAdaptive.dark.uiColor : borderAdaptive.light.uiColor
    }
}
