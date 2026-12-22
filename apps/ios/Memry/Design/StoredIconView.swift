import SwiftUI

/// Parsed representation of a stored icon value (`emoji`, `icon:<HugeIconsName>`,
/// `custom:<id>`, or unrenderable legacy name). Self-contained so `MemryWidgets`
/// can render badges without pulling in feature models.
enum StoredIconKind: Equatable, Sendable {
    case emoji(String)
    case hugeIcon(String)
    case custom(String)
    case none

    static func parse(_ value: String?, bundle: Bundle = .main) -> StoredIconKind {
        guard let value, !value.isEmpty else { return .none }
        if value.hasPrefix("custom:") {
            let id = String(value.dropFirst("custom:".count))
            return id.isEmpty ? .none : .custom(id)
        }
        if value.hasPrefix("icon:") {
            let name = String(value.dropFirst("icon:".count))
            if !name.isEmpty, HugeIconCatalog.hasIcon(named: name, bundle: bundle) {
                return .hugeIcon(name)
            }
            return .none
        }
        if value.unicodeScalars.contains(where: { !$0.isASCII }) {
            return .emoji(value)
        }
        return .none
    }

    /// Accessibility description for VoiceOver, or `nil` when nothing is set.
    var accessibilityLabel: String? {
        switch self {
        case let .emoji(glyph): glyph
        case let .hugeIcon(name): HugeIconCatalog.displayName(name)
        case .custom, .none: nil
        }
    }

    var isRenderable: Bool {
        switch self {
        case .emoji, .hugeIcon, .custom: true
        case .none: false
        }
    }
}

/// Renders one stored icon value (`emoji`, `icon:<HugeIconsName>`, or
/// `custom:<id>`), optionally inside the 18-swatch tinted rounded-square badge
/// shared with desktop (`render-note-icon.tsx`).
///
/// - `badge == false` (default): bare icon/emoji with no container — used by
///   excluded surfaces (Tags, Projects, Vault icons, Templates).
/// - `badge == true`: rounded-square tinted badge when an icon or emoji is set
///   (default gray when `iconColor == nil`); bare `fallback` SF Symbol with no
///   badge when no icon/emoji is set.
struct StoredIconView: View {
    let value: String?
    var fallback: String?
    var badge: Bool = false
    var iconColor: String?
    var badgeSize: CGFloat = 22
    var cornerRadius: CGFloat?
    var iconSize: CGFloat = 16
    var bundle: Bundle = .main

    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let kind = StoredIconKind.parse(value, bundle: bundle)
        if badge {
            badgeBody(kind)
        } else {
            plainBody(kind)
        }
    }

    @ViewBuilder
    private func plainBody(_ kind: StoredIconKind) -> some View {
        switch kind {
        case let .emoji(glyph):
            Text(glyph)
        case let .hugeIcon(name):
            HugeIconView(name: name, bundle: bundle)
                .frame(width: iconSize, height: iconSize)
        case .custom:
            Image(systemName: "square").hidden()
        case .none:
            if let fallback {
                Image(systemName: fallback)
            }
        }
    }

    @ViewBuilder
    private func badgeBody(_ kind: StoredIconKind) -> some View {
        let tone = Tokens.IconColor.resolve(iconColor).tone
        let radius = cornerRadius ?? max(5, (badgeSize * 0.28).rounded())
        let borderWidth = max(1 / max(displayScale, 1), 0.75)

        switch kind {
        case let .emoji(glyph):
            Text(glyph)
                .font(.system(size: badgeSize * 0.58))
                .minimumScaleFactor(0.5)
                .lineLimit(1)
                .frame(width: badgeSize, height: badgeSize)
                .background(tone.bg.color, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .strokeBorder(tone.border.color, lineWidth: borderWidth)
                )

        case let .hugeIcon(name):
            let glyphSide = (badgeSize * 0.65).rounded(.toNearestOrAwayFromZero)
            HugeIconView(name: name, bundle: bundle)
                .foregroundStyle(tone.fg.color)
                .frame(width: glyphSide, height: glyphSide)
                .frame(width: badgeSize, height: badgeSize)
                .background(tone.bg.color, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .strokeBorder(tone.border.color, lineWidth: borderWidth)
                )

        case .custom:
            Color.clear
                .frame(width: badgeSize, height: badgeSize)
                .background(tone.bg.color, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .strokeBorder(tone.border.color, lineWidth: borderWidth)
                )

        case .none:
            if let fallback {
                Image(systemName: fallback)
            }
        }
    }
}
