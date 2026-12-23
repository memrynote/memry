import SwiftUI

/// Menu's sheet: the pages that did not fit the bar, then Settings. A pick
/// shows under the Menu tab; the page behind the sheet does not change until
/// then. The sheet is as tall as its rows, not half the screen.
struct VaultMenuSheet: View {
    let pages: [VaultTab]
    let select: (VaultTab) -> Void
    @State private var height: CGFloat = 200

    var body: some View {
        VStack(spacing: 0) {
            ForEach(pages, id: \.self) { page in
                row(page, title: page.title, symbol: page.symbol)
            }
            if !pages.isEmpty {
                Divider().padding(.vertical, Tokens.Space.tight)
            }
            row(.more, title: SettingsCopy.title, symbol: "gearshape")
        }
        .padding(.horizontal, Tokens.Space.inset)
        .padding(.top, Tokens.Space.section)
        .padding(.bottom, Tokens.Space.small)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
    }

    private func row(_ page: VaultTab, title: String, symbol: String) -> some View {
        Button { select(page) } label: {
            Label(title, systemImage: symbol)
                .foregroundStyle(Tokens.Text.primary.color)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(page == .more ? "menu.settings" : "menu.\(page.rawValue)")
    }
}
