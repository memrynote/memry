import SwiftUI
import UIKit

// Lens step 05 (#5978). Page preview carousel and reorderable thumbnail strip
// for `LensReviewView`. Uses logical leading/trailing layout, 44pt hit targets,
// ink-derived selection border (`Tokens.Line.focus`), drag-and-drop reorder,
// and VoiceOver page numbering with custom reorder/delete actions.

struct LensPageStripView: View {
    let pages: [LensCapturedPage]
    @Binding var selectedPageId: UUID?
    let previewHeight: CGFloat
    var isEditingEnabled = true
    let onRemove: (UUID) -> Void
    let onMove: (IndexSet, Int) -> Void
    let onMoveStep: (UUID, Int) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.layoutDirection) private var layoutDirection

    private var selectedIndex: Int {
        guard let selectedPageId,
              let index = pages.firstIndex(where: { $0.id == selectedPageId }) else { return 0 }
        return index
    }

    private var currentPage: LensCapturedPage? {
        guard !pages.isEmpty else { return nil }
        return pages[min(selectedIndex, pages.count - 1)]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            carousel
            pageActionBar
            if pages.count > 1 {
                thumbnailStrip
            }
        }
    }

    private var carousel: some View {
        TabView(selection: pageSelectionBinding) {
            ForEach(Array(pages.enumerated()), id: \.element.id) { index, page in
                Image(uiImage: page.image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(Tokens.Space.small)
                    .accessibilityLabel("Page \(index + 1) of \(pages.count)")
                    .tag(page.id)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .frame(height: previewHeight)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
        .overlay {
            RoundedRectangle(cornerRadius: Tokens.Radius.card)
                .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
        }
        .accessibilityIdentifier("lens.review.carousel")
    }

    // At accessibility sizes the indicator gets its own row so the controls
    // keep enough width for "Remove" to stay on one line.
    private var pageActionBar: some View {
        let isStacked = dynamicTypeSize.isAccessibilitySize
        let layout = isStacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Tokens.Space.tight))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.small))
        return layout {
            Text("Page \(selectedIndex + 1) of \(pages.count)")
                .font(Tokens.Typography.caption.font.monospacedDigit())
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityIdentifier("lens.review.pageIndicator")
            if !isStacked {
                Spacer(minLength: Tokens.Space.small)
            }
            pageControls
        }
    }

    private var pageControls: some View {
        HStack(spacing: Tokens.Space.small) {
            if pages.count > 1, let page = currentPage {
                moveButtons(for: page)
            }
            if let page = currentPage {
                Button(role: .destructive) {
                    onRemove(page.id)
                } label: {
                    Label("Remove", systemImage: "trash")
                        .font(Tokens.Typography.caption.font.weight(.medium))
                        .lineLimit(1)
                        .fixedSize()
                        .foregroundStyle(Tokens.Interaction.destructive.color)
                        .padding(.horizontal, Tokens.Space.small)
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(!isEditingEnabled)
                .accessibilityLabel("Remove page \(selectedIndex + 1)")
                .accessibilityIdentifier("lens.review.removeCurrentPage")
            }
        }
    }

    private func moveButtons(for page: LensCapturedPage) -> some View {
        HStack(spacing: Tokens.Space.tight) {
            Button {
                onMoveStep(page.id, -1)
            } label: {
                Image(systemName: "chevron.backward")
                    .font(Tokens.Typography.caption.font.weight(.semibold))
                    .foregroundStyle(
                        selectedIndex > 0 && isEditingEnabled ? Tokens.Text.primary.color : Tokens.Text.tertiary.color
                    )
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!isEditingEnabled || selectedIndex == 0)
            .accessibilityLabel("Move page earlier")

            Button {
                onMoveStep(page.id, 1)
            } label: {
                Image(systemName: "chevron.forward")
                    .font(Tokens.Typography.caption.font.weight(.semibold))
                    .foregroundStyle(
                        selectedIndex < pages.count - 1 && isEditingEnabled
                            ? Tokens.Text.primary.color
                            : Tokens.Text.tertiary.color
                    )
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!isEditingEnabled || selectedIndex >= pages.count - 1)
            .accessibilityLabel("Move page later")
        }
    }

    private var thumbnailStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Tokens.Space.small) {
                ForEach(Array(pages.enumerated()), id: \.element.id) { index, page in
                    thumbnailCell(page: page, index: index)
                }
            }
            .padding(.vertical, Tokens.Space.tight)
        }
        .accessibilityIdentifier("lens.review.pageStrip")
    }

    private func thumbnailCell(page: LensCapturedPage, index: Int) -> some View {
        let isSelected = page.id == currentPage?.id
        return ZStack(alignment: .topTrailing) {
            thumbnailButton(page: page, index: index, isSelected: isSelected)
            // The 60pt cell cannot fit both badges at accessibility sizes; the
            // Remove button and the "Delete page" VoiceOver action cover deletion.
            if !dynamicTypeSize.isAccessibilitySize {
                deleteThumbnailButton(page: page, index: index)
            }
        }
        .draggable(page.id.uuidString) {
            Image(uiImage: page.image)
                .resizable()
                .scaledToFill()
                .frame(width: 52, height: 66)
                .clipShape(.rect(cornerRadius: Tokens.Radius.control))
        }
        .dropDestination(for: String.self) { items, _ in
            handleDrop(items: items, onto: page.id)
        }
    }

    private func thumbnailButton(page: LensCapturedPage, index: Int, isSelected: Bool) -> some View {
        Button { selectedPageId = page.id } label: {
            ZStack(alignment: .bottomLeading) {
                Image(uiImage: page.image)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 60, height: 76)
                    .clipped()
                Text("\(index + 1)")
                    .font(Tokens.Typography.caption.font.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Tokens.Canvas.background.color)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Tokens.Text.primary.color, in: .capsule)
                    .padding(Tokens.Space.tight)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
            .clipShape(.rect(cornerRadius: Tokens.Radius.control))
            .overlay {
                RoundedRectangle(cornerRadius: Tokens.Radius.control)
                    .strokeBorder(
                        isSelected ? Tokens.Line.focus.color : Tokens.Line.border.color,
                        lineWidth: isSelected ? 2 : Tokens.Size.hairline
                    )
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Page \(index + 1) of \(pages.count)")
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(named: "Delete page") { onRemove(page.id) }
        .accessibilityAction(named: "Move earlier") { onMoveStep(page.id, -1) }
        .accessibilityAction(named: "Move later") { onMoveStep(page.id, 1) }
    }

    private func deleteThumbnailButton(page: LensCapturedPage, index: Int) -> some View {
        Button { onRemove(page.id) } label: {
            Image(systemName: "xmark.circle.fill")
                .font(.body)
                .symbolRenderingMode(.palette)
                .foregroundStyle(Tokens.Canvas.background.color, Tokens.Text.primary.color)
                .frame(
                    width: Tokens.Size.minimumHitArea,
                    height: Tokens.Size.minimumHitArea,
                    alignment: .topTrailing
                )
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!isEditingEnabled)
        // `.offset` is not mirrored; push the badge outward past the trailing corner.
        .offset(x: layoutDirection == .rightToLeft ? -6 : 6, y: -6)
        .accessibilityLabel("Delete page \(index + 1)")
        .accessibilityIdentifier("lens.review.deletePage.\(index)")
    }

    private func handleDrop(items: [String], onto targetId: UUID) -> Bool {
        guard isEditingEnabled,
              let idString = items.first,
              let movedId = UUID(uuidString: idString),
              let fromIndex = pages.firstIndex(where: { $0.id == movedId }),
              let toIndex = pages.firstIndex(where: { $0.id == targetId }),
              fromIndex != toIndex else {
            return false
        }
        let targetOffset = toIndex > fromIndex ? toIndex + 1 : toIndex
        onMove(IndexSet(integer: fromIndex), targetOffset)
        return true
    }

    private var pageSelectionBinding: Binding<UUID> {
        Binding(
            get: { currentPage?.id ?? UUID() },
            set: { selectedPageId = $0 }
        )
    }
}
