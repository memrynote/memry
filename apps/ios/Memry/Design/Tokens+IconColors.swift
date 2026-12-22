import SwiftUI

extension Tokens {
    /// 18-swatch (3x6) theme-aware icon background palette mirroring
    /// `packages/contracts/src/icon-colors.ts` (Light/Dark hex parity + >= 4.5:1 WCAG AA).
    enum IconColor: String, CaseIterable, Identifiable, Sendable {
        case `default`
        case coral
        case pink
        case orchid
        case purple
        case indigo
        case cobalt
        case blue
        case sky
        case cyan
        case teal
        case emerald
        case green
        case lime
        case yellow
        case amber
        case orange
        case red

        var id: String { rawValue }

        /// Exact 3x6 swatch layout from `ICON_COLOR_ROWS`.
        static let rows: [[IconColor]] = [
            [.default, .coral, .pink, .orchid, .purple, .indigo],
            [.cobalt, .blue, .sky, .cyan, .teal, .emerald],
            [.green, .lime, .yellow, .amber, .orange, .red],
        ]

        struct Tone: Sendable, Equatable {
            let bg: AdaptiveColor
            let border: AdaptiveColor
            let fg: AdaptiveColor
            let swatchBg: AdaptiveColor
            let swatchBorder: AdaptiveColor
            let swatchCheck: AdaptiveColor
        }

        private static let swatchCheck = AdaptiveColor(light: 0x1F1E1C, dark: 0xF5F4F0)

        var tone: Tone {
            switch self {
            case .default:
                Tone(
                    bg: AdaptiveColor(light: 0xEFEFEE, dark: 0x2A2A28),
                    border: AdaptiveColor(light: 0xD8D8D4, dark: 0x3E3E3B),
                    fg: AdaptiveColor(light: 0x52514E, dark: 0xC8C6C1),
                    swatchBg: AdaptiveColor(light: 0xECECEB, dark: 0x2E2E2B),
                    swatchBorder: AdaptiveColor(light: 0xC7C7C3, dark: 0x4D4D49),
                    swatchCheck: Self.swatchCheck
                )
            case .coral:
                Tone(
                    bg: AdaptiveColor(light: 0xFFE8E5, dark: 0x3B2220),
                    border: AdaptiveColor(light: 0xF9B7B0, dark: 0x663430),
                    fg: AdaptiveColor(light: 0xB02F27, dark: 0xFCA59D),
                    swatchBg: AdaptiveColor(light: 0xFFE1DD, dark: 0x422523),
                    swatchBorder: AdaptiveColor(light: 0xF49388, dark: 0x9A4842),
                    swatchCheck: Self.swatchCheck
                )
            case .pink:
                Tone(
                    bg: AdaptiveColor(light: 0xFFE7F1, dark: 0x3A202B),
                    border: AdaptiveColor(light: 0xF7B4D0, dark: 0x663149),
                    fg: AdaptiveColor(light: 0xAD2660, dark: 0xF9A8CB),
                    swatchBg: AdaptiveColor(light: 0xFFDFEC, dark: 0x412330),
                    swatchBorder: AdaptiveColor(light: 0xF28DB8, dark: 0x99426A),
                    swatchCheck: Self.swatchCheck
                )
            case .orchid:
                Tone(
                    bg: AdaptiveColor(light: 0xF8E8FF, dark: 0x34203C),
                    border: AdaptiveColor(light: 0xE4B5FA, dark: 0x5A316B),
                    fg: AdaptiveColor(light: 0x8528AD, dark: 0xE3A8FA),
                    swatchBg: AdaptiveColor(light: 0xF5DFFF, dark: 0x3A2444),
                    swatchBorder: AdaptiveColor(light: 0xD890F5, dark: 0x8545A0),
                    swatchCheck: Self.swatchCheck
                )
            case .purple:
                Tone(
                    bg: AdaptiveColor(light: 0xF0E9FF, dark: 0x2C213D),
                    border: AdaptiveColor(light: 0xD2BCFA, dark: 0x4D3670),
                    fg: AdaptiveColor(light: 0x652EB3, dark: 0xCCB0FA),
                    swatchBg: AdaptiveColor(light: 0xEBE1FF, dark: 0x332647),
                    swatchBorder: AdaptiveColor(light: 0xBA9AF6, dark: 0x744FA8),
                    swatchCheck: Self.swatchCheck
                )
            case .indigo:
                Tone(
                    bg: AdaptiveColor(light: 0xEAEBFF, dark: 0x23243F),
                    border: AdaptiveColor(light: 0xBFC2FA, dark: 0x3D4073),
                    fg: AdaptiveColor(light: 0x3E3EB0, dark: 0xB2B5FA),
                    swatchBg: AdaptiveColor(light: 0xE3E5FF, dark: 0x292A48),
                    swatchBorder: AdaptiveColor(light: 0x9CA0F6, dark: 0x5D61AD),
                    swatchCheck: Self.swatchCheck
                )
            case .cobalt:
                Tone(
                    bg: AdaptiveColor(light: 0xE6EEFF, dark: 0x1E283E),
                    border: AdaptiveColor(light: 0xB3CBFA, dark: 0x344873),
                    fg: AdaptiveColor(light: 0x274CAD, dark: 0xA2C0FA),
                    swatchBg: AdaptiveColor(light: 0xDEE8FF, dark: 0x232E47),
                    swatchBorder: AdaptiveColor(light: 0x8BB0F5, dark: 0x4E6CAD),
                    swatchCheck: Self.swatchCheck
                )
            case .blue:
                Tone(
                    bg: AdaptiveColor(light: 0xE3F1FF, dark: 0x1C2B3C),
                    border: AdaptiveColor(light: 0xA8D2FA, dark: 0x2E4C6E),
                    fg: AdaptiveColor(light: 0x1A59A3, dark: 0x96C9FA),
                    swatchBg: AdaptiveColor(light: 0xDAECFF, dark: 0x203144),
                    swatchBorder: AdaptiveColor(light: 0x7ABAF5, dark: 0x4472A6),
                    swatchCheck: Self.swatchCheck
                )
            case .sky:
                Tone(
                    bg: AdaptiveColor(light: 0xDFF4FF, dark: 0x1A2D3A),
                    border: AdaptiveColor(light: 0x99DBFA, dark: 0x2B5069),
                    fg: AdaptiveColor(light: 0x0E618A, dark: 0x8AD4FA),
                    swatchBg: AdaptiveColor(light: 0xD5EFFF, dark: 0x1E3442),
                    swatchBorder: AdaptiveColor(light: 0x66C6F5, dark: 0x3F799E),
                    swatchCheck: Self.swatchCheck
                )
            case .cyan:
                Tone(
                    bg: AdaptiveColor(light: 0xDCF7FA, dark: 0x182F33),
                    border: AdaptiveColor(light: 0x8EE0EB, dark: 0x29545C),
                    fg: AdaptiveColor(light: 0x0B6774, dark: 0x7CE0EC),
                    swatchBg: AdaptiveColor(light: 0xD0F3F8, dark: 0x1D363A),
                    swatchBorder: AdaptiveColor(light: 0x56CADF, dark: 0x3C7E8A),
                    swatchCheck: Self.swatchCheck
                )
            case .teal:
                Tone(
                    bg: AdaptiveColor(light: 0xDCF7F0, dark: 0x18302B),
                    border: AdaptiveColor(light: 0x8FE0CC, dark: 0x29574D),
                    fg: AdaptiveColor(light: 0x0F6954, dark: 0x7EE2CA),
                    swatchBg: AdaptiveColor(light: 0xD0F4EA, dark: 0x1D3832),
                    swatchBorder: AdaptiveColor(light: 0x5ACFB3, dark: 0x3D8273),
                    swatchCheck: Self.swatchCheck
                )
            case .emerald:
                Tone(
                    bg: AdaptiveColor(light: 0xDFF7E9, dark: 0x1A3023),
                    border: AdaptiveColor(light: 0x96DFB5, dark: 0x2D573E),
                    fg: AdaptiveColor(light: 0x156A3B, dark: 0x86E2AD),
                    swatchBg: AdaptiveColor(light: 0xD3F3E1, dark: 0x1F3829),
                    swatchBorder: AdaptiveColor(light: 0x61CC8E, dark: 0x43825D),
                    swatchCheck: Self.swatchCheck
                )
            case .green:
                Tone(
                    bg: AdaptiveColor(light: 0xE6F7DE, dark: 0x20301B),
                    border: AdaptiveColor(light: 0xA7DF8F, dark: 0x38572D),
                    fg: AdaptiveColor(light: 0x286A17, dark: 0x9BE282),
                    swatchBg: AdaptiveColor(light: 0xDCF3D2, dark: 0x25381F),
                    swatchBorder: AdaptiveColor(light: 0x7ACB5A, dark: 0x538244),
                    swatchCheck: Self.swatchCheck
                )
            case .lime:
                Tone(
                    bg: AdaptiveColor(light: 0xEFF7D6, dark: 0x292F17),
                    border: AdaptiveColor(light: 0xC6DF77, dark: 0x495426),
                    fg: AdaptiveColor(light: 0x48640C, dark: 0xC7E272),
                    swatchBg: AdaptiveColor(light: 0xE8F3C5, dark: 0x30371B),
                    swatchBorder: AdaptiveColor(light: 0xA6CC40, dark: 0x6D7E38),
                    swatchCheck: Self.swatchCheck
                )
            case .yellow:
                Tone(
                    bg: AdaptiveColor(light: 0xFFF6D1, dark: 0x332D15),
                    border: AdaptiveColor(light: 0xF5DA6B, dark: 0x5E5122),
                    fg: AdaptiveColor(light: 0x7A5900, dark: 0xF5D66B),
                    swatchBg: AdaptiveColor(light: 0xFFF0B5, dark: 0x3C3519),
                    swatchBorder: AdaptiveColor(light: 0xEEC734, dark: 0x8C7832),
                    swatchCheck: Self.swatchCheck
                )
            case .amber:
                Tone(
                    bg: AdaptiveColor(light: 0xFFF0D6, dark: 0x362917),
                    border: AdaptiveColor(light: 0xF7C97A, dark: 0x634824),
                    fg: AdaptiveColor(light: 0x8C4C06, dark: 0xF7C374),
                    swatchBg: AdaptiveColor(light: 0xFFE7BF, dark: 0x3F301B),
                    swatchBorder: AdaptiveColor(light: 0xF0AD44, dark: 0x946B35),
                    swatchCheck: Self.swatchCheck
                )
            case .orange:
                Tone(
                    bg: AdaptiveColor(light: 0xFFEDE0, dark: 0x38251A),
                    border: AdaptiveColor(light: 0xF7BC91, dark: 0x663F29),
                    fg: AdaptiveColor(light: 0xA63E12, dark: 0xF9B080),
                    swatchBg: AdaptiveColor(light: 0xFFE2CE, dark: 0x412B1E),
                    swatchBorder: AdaptiveColor(light: 0xF0985E, dark: 0x995E3D),
                    swatchCheck: Self.swatchCheck
                )
            case .red:
                Tone(
                    bg: AdaptiveColor(light: 0xFFE5E7, dark: 0x392023),
                    border: AdaptiveColor(light: 0xF7A9B0, dark: 0x663138),
                    fg: AdaptiveColor(light: 0xB02434, dark: 0xFA9FA8),
                    swatchBg: AdaptiveColor(light: 0xFFDADF, dark: 0x422428),
                    swatchBorder: AdaptiveColor(light: 0xF0818C, dark: 0x994752),
                    swatchCheck: Self.swatchCheck
                )
            }
        }

        /// The wire/storage value (`nil` for `.default`, matching `normalizeIconColor`).
        var storedValue: String? {
            self == .default ? nil : rawValue
        }

        static func normalize(_ raw: String?) -> IconColor? {
            guard let raw, !raw.isEmpty, raw != IconColor.default.rawValue else { return nil }
            return IconColor(rawValue: raw)
        }

        static func resolve(_ raw: String?) -> IconColor {
            normalize(raw) ?? .default
        }

        var accessibilityName: String {
            switch self {
            case .default: String(localized: "Default gray")
            case .coral: String(localized: "Coral")
            case .pink: String(localized: "Pink")
            case .orchid: String(localized: "Orchid")
            case .purple: String(localized: "Purple")
            case .indigo: String(localized: "Indigo")
            case .cobalt: String(localized: "Cobalt")
            case .blue: String(localized: "Blue")
            case .sky: String(localized: "Sky")
            case .cyan: String(localized: "Cyan")
            case .teal: String(localized: "Teal")
            case .emerald: String(localized: "Emerald")
            case .green: String(localized: "Green")
            case .lime: String(localized: "Lime")
            case .yellow: String(localized: "Yellow")
            case .amber: String(localized: "Amber")
            case .orange: String(localized: "Orange")
            case .red: String(localized: "Red")
            }
        }
    }
}
