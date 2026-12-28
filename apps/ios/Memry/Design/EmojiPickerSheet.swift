import Foundation
import SwiftUI
import Synchronization

// Icon & Emoji picker matching desktop's two-step flow:
// - Default initializer: emoji-only (for surfaces without iconColor/HugeIcons).
// - Opt-in `currentColor` + `onSelect` initializer (notes, folders, canvases):
//   Emoji + HugeIcons tabs with search, quick recolor when an icon is set,
//   3x6 pastel background color step (default gray pre-selected), and Remove
//   clearing both icon and `iconColor`.

/// One category of the picker: an id and its emoji with lowercase search text.
struct EmojiCategory: Identifiable, Equatable, Sendable {
    struct Entry: Equatable, Sendable {
        let emoji: String
        let searchText: String
    }

    let id: String
    let entries: [Entry]

    var title: String {
        switch id {
        case "people": String(localized: "Smileys & people")
        case "nature": String(localized: "Animals & nature")
        case "foods": String(localized: "Food & drink")
        case "activity": String(localized: "Activity", comment: "Emoji category: sports and activities")
        case "places": String(localized: "Travel & places")
        case "objects": String(localized: "Objects", comment: "Emoji category: objects")
        case "symbols": String(localized: "Symbols", comment: "Emoji category: symbols")
        case "flags": String(localized: "Flags")
        default: id.capitalized
        }
    }

    var symbol: String {
        switch id {
        case "people": "face.smiling"
        case "nature": "leaf"
        case "foods": "fork.knife"
        case "activity": "figure.run"
        case "places": "airplane"
        case "objects": "lightbulb"
        case "symbols": "heart"
        case "flags": "flag"
        default: "circle"
        }
    }
}

enum EmojiCatalog {
    private struct Cache: Sendable {
        var main: [EmojiCategory]?
        var bundles: [URL: [EmojiCategory]] = [:]
    }

    private static let cache = Mutex(Cache())

    static func load(bundle: Bundle = .main) -> [EmojiCategory] {
        let isMain = bundle === Bundle.main
        if isMain {
            if let cached = cache.withLock({ $0.main }) { return cached }
        } else {
            let url = bundle.bundleURL
            if let cached = cache.withLock({ $0.bundles[url] }) { return cached }
        }
        let loaded = decode(bundle: bundle)
        guard !loaded.isEmpty else { return [] }
        if isMain {
            cache.withLock { $0.main = loaded }
        } else {
            let url = bundle.bundleURL
            cache.withLock { $0.bundles[url] = loaded }
        }
        return loaded
    }

    static func clearCache() {
        cache.withLock {
            $0.main = nil
            $0.bundles.removeAll()
        }
    }

    private static func decode(bundle: Bundle) -> [EmojiCategory] {
        guard let url = bundle.url(forResource: "emoji", withExtension: "json") else {
            Log.interface.error("the emoji list could not be read")
            return []
        }
        do {
            let data = try Data(contentsOf: url)
            let raw = try JSONDecoder().decode([RawCategory].self, from: data)
            return raw.map { category in
                EmojiCategory(
                    id: category.id,
                    entries: category.emojis.compactMap { pair in
                        pair.count == 2 ? EmojiCategory.Entry(emoji: pair[0], searchText: pair[1]) : nil
                    }
                )
            }
        } catch {
            Log.interface.error("the emoji list could not be read")
            return []
        }
    }

    static func search(_ query: String, in categories: [EmojiCategory]) -> [String] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return [] }
        return categories.flatMap(\.entries)
            .filter { entry in words.allSatisfy { entry.searchText.contains($0) } }
            .map(\.emoji)
    }

    private struct RawCategory: Decodable {
        let id: String
        let emojis: [[String]]
    }
}

struct EmojiPickerSheet: View {
    private enum Tab: String, CaseIterable {
        case emoji
        case icons
    }

    /// The icon the item has now; a non-`nil` value enables Remove.
    let current: String?
    /// Current `iconColor` when the badge/color flow is enabled.
    let currentColor: String?
    /// Whether HugeIcons + 3x6 background color step are enabled (notes, folders, canvases).
    let supportsIconsAndColors: Bool
    /// Called with `(icon, iconColor)`; `nil` icon clears both.
    let onSelect: (String?, String?) -> Void

    @State private var categories = EmojiCatalog.load()
    @State private var query = ""
    @State private var tab: Tab
    @State private var pendingIcon: String?
    @State private var selectedColor: Tokens.IconColor
    @State private var showingColorStep = false

    private let columns = [GridItem(.adaptive(minimum: 44), spacing: 0)]

    private var hasQuery: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    /// Emoji-only initializer for surfaces outside the badge/color scope.
    init(current: String?, choose: @escaping (String?) -> Void) {
        self.current = current
        self.currentColor = nil
        self.supportsIconsAndColors = false
        self.onSelect = { icon, _ in choose(icon) }
        self._tab = State(initialValue: .emoji)
        self._selectedColor = State(initialValue: .default)
    }

    /// Opt-in initializer with Emoji + HugeIcons tabs and 3x6 background color step.
    init(
        current: String?,
        currentColor: String?,
        onSelect: @escaping (String?, String?) -> Void
    ) {
        self.current = current
        self.currentColor = currentColor
        self.supportsIconsAndColors = true
        self.onSelect = onSelect
        let initialTab: Tab = (current?.hasPrefix("icon:") == true) ? .icons : .emoji
        self._tab = State(initialValue: initialTab)
        self._selectedColor = State(initialValue: Tokens.IconColor.resolve(currentColor))
    }

    var body: some View {
        NavigationStack {
            Group {
                if supportsIconsAndColors && showingColorStep, let pendingIcon {
                    colorStepView(for: pendingIcon)
                } else {
                    glyphPickerView
                }
            }
            .navigationTitle(showingColorStep ? String(localized: "Background color") : String(localized: "Icon"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if showingColorStep {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(String(localized: "Back")) {
                            showingColorStep = false
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(String(localized: "Done")) {
                            onSelect(pendingIcon, selectedColor.storedValue)
                        }
                        .fontWeight(.semibold)
                    }
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(String(localized: "Remove")) {
                            onSelect(nil, nil)
                        }
                        .disabled(current == nil)
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private var glyphPickerView: some View {
        VStack(spacing: 0) {
            if supportsIconsAndColors {
                VStack(spacing: Tokens.Space.small) {
                    Picker(String(localized: "Icon type"), selection: $tab) {
                        Text(String(localized: "Emoji")).tag(Tab.emoji)
                        Text(String(localized: "Icons")).tag(Tab.icons)
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, Tokens.Space.screenInline)

                    if let current, StoredIconKind.parse(current).isRenderable {
                        quickRecolorRow(current: current)
                    }
                }
                .padding(.top, Tokens.Space.small)
                .padding(.bottom, Tokens.Space.small)
            }

            if tab == .emoji || !supportsIconsAndColors {
                emojiPickerBody
            } else {
                hugeIconsBody
            }
        }
        .searchable(
            text: $query,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: tab == .icons && supportsIconsAndColors
                ? Text(String(localized: "Search icons"))
                : Text(String(localized: "Search emoji"))
        )
    }

    private func quickRecolorRow(current: String) -> some View {
        Button {
            pendingIcon = current
            selectedColor = Tokens.IconColor.resolve(currentColor)
            showingColorStep = true
        } label: {
            HStack(spacing: Tokens.Space.small) {
                StoredIconView(
                    value: current,
                    badge: true,
                    iconColor: currentColor,
                    badgeSize: 28
                )
                Text(String(localized: "Change background color"))
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                Spacer()
                Text(Tokens.IconColor.resolve(currentColor).accessibilityName)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                Image(systemName: "chevron.forward")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Tokens.Text.tertiary.color)
            }
            .padding(.horizontal, Tokens.Space.medium)
            .frame(minHeight: 44)
            .background(Tokens.Canvas.surface.color, in: RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, Tokens.Space.screenInline)
    }

    private var emojiPickerBody: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                ScrollView {
                    if hasQuery {
                        emojiResults
                    } else {
                        LazyVStack(alignment: .leading, spacing: Tokens.Space.medium, pinnedViews: []) {
                            ForEach(categories) { category in
                                Text(category.title)
                                    .font(Tokens.Typography.caption.font)
                                    .foregroundStyle(Tokens.Text.secondary.color)
                                    .padding(.horizontal, Tokens.Space.screenInline)
                                    .id(category.id)
                                    .accessibilityAddTraits(.isHeader)
                                emojiGrid(category.entries.map(\.emoji))
                            }
                        }
                        .padding(.vertical, Tokens.Space.medium)
                    }
                }
                .scrollDismissesKeyboard(.immediately)
                if !hasQuery { categoryBar(proxy) }
            }
        }
    }

    @ViewBuilder
    private var emojiResults: some View {
        let found = EmojiCatalog.search(query, in: categories)
        if found.isEmpty {
            Text(String(localized: "No emoji match “\(query)”."))
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(maxWidth: .infinity)
                .padding(Tokens.Space.screenInline)
        } else {
            emojiGrid(found).padding(.vertical, Tokens.Space.medium)
        }
    }

    private func emojiGrid(_ emoji: [String]) -> some View {
        LazyVGrid(columns: columns, spacing: 0) {
            ForEach(emoji, id: \.self) { symbol in
                Button {
                    pickGlyph(symbol)
                } label: {
                    Text(symbol)
                        .font(.system(size: 28))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(
                            symbol == current ? Tokens.Text.secondary.color.opacity(0.15) : .clear,
                            in: RoundedRectangle(cornerRadius: 8)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(symbol)
            }
        }
        .padding(.horizontal, Tokens.Space.small)
    }

    private var hugeIconsBody: some View {
        let names = hasQuery ? HugeIconCatalog.search(query) : HugeIconCatalog.allNames()
        return ScrollView {
            if names.isEmpty {
                Text(String(localized: "No icons match “\(query)”."))
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .frame(maxWidth: .infinity)
                    .padding(Tokens.Space.screenInline)
            } else {
                LazyVGrid(columns: columns, spacing: 4) {
                    ForEach(names, id: \.self) { name in
                        let stored = "icon:\(name)"
                        Button {
                            pickGlyph(stored)
                        } label: {
                            HugeIconView(name: name)
                                .foregroundStyle(Tokens.Text.primary.color)
                                .frame(width: 22, height: 22)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(
                                    stored == current ? Tokens.Text.secondary.color.opacity(0.15) : .clear,
                                    in: RoundedRectangle(cornerRadius: 8)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(HugeIconCatalog.displayName(name))
                    }
                }
                .padding(.horizontal, Tokens.Space.small)
                .padding(.vertical, Tokens.Space.medium)
            }
        }
        .scrollDismissesKeyboard(.immediately)
    }

    private func colorStepView(for icon: String) -> some View {
        ScrollView {
            VStack(spacing: Tokens.Space.section) {
                StoredIconView(
                    value: icon,
                    badge: true,
                    iconColor: selectedColor.storedValue,
                    badgeSize: 56,
                    cornerRadius: 14
                )
                .padding(.top, Tokens.Space.medium)
                .accessibilityLabel(
                    StoredIconKind.parse(icon).accessibilityLabel ?? String(localized: "Icon")
                )

                VStack(spacing: Tokens.Space.small) {
                    ForEach(Array(Tokens.IconColor.rows.enumerated()), id: \.offset) { _, row in
                        HStack(spacing: Tokens.Space.small) {
                            ForEach(row) { swatch in
                                swatchButton(swatch)
                            }
                        }
                    }
                }
                .padding(.horizontal, Tokens.Space.screenInline)

                if current != nil {
                    Button(role: .destructive) {
                        onSelect(nil, nil)
                    } label: {
                        Text(String(localized: "Remove icon"))
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .padding(.horizontal, Tokens.Space.screenInline)
                }
            }
            .padding(.bottom, Tokens.Space.section)
        }
    }

    private func swatchButton(_ swatch: Tokens.IconColor) -> some View {
        let tone = swatch.tone
        let isSelected = swatch == selectedColor
        return Button {
            selectedColor = swatch
        } label: {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(tone.swatchBg.color)
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(
                                isSelected ? tone.fg.color : tone.swatchBorder.color,
                                lineWidth: isSelected ? 2 : 1
                            )
                    )
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(tone.swatchCheck.color)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .aspectRatio(1, contentMode: .fit)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(swatch.accessibilityName)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }

    private func pickGlyph(_ value: String) {
        if supportsIconsAndColors {
            pendingIcon = value
            showingColorStep = true
        } else {
            onSelect(value, nil)
        }
    }

    private func categoryBar(_ proxy: ScrollViewProxy) -> some View {
        HStack {
            ForEach(categories) { category in
                Button {
                    withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(category.id, anchor: .top) }
                } label: {
                    Image(systemName: category.symbol)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityLabel(category.title)
            }
        }
        .foregroundStyle(Tokens.Text.secondary.color)
        .padding(.horizontal, Tokens.Space.small)
        .background(.bar)
    }
}
