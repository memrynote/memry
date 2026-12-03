import SwiftUI

// #6682. The focused pane's 2pt accent, which `NotesDetailColumn` draws along
// the top of a pane while both show. Over a cover it would cut across the
// photo, so a pane whose note has one draws it along the band's bottom edge
// instead, where the cover meets the page (`DESIGN.md` › Tablet).
//
// **Follows the band.** The band reports its bottom edge on screen through the
// pane's `NotesPaneCover`, and reports it again as the page scrolls, so the
// accent rides the band's edge. Once the band has scrolled off the top, the
// accent stays at the pane's top: it is never lost above the pane.

/// What a pane's note page tells the pane about its cover.
@MainActor
@Observable
final class NotesPaneCover {
    /// The cover band's bottom edge in window coordinates, `nil` while the
    /// pane's note has no cover.
    private(set) var bottom: CGFloat?
    /// The note that reported `bottom`, so a note leaving does not clear the
    /// edge a note arriving has just reported.
    private var note: String?

    func place(_ bottom: CGFloat, for note: String) {
        self.note = note
        self.bottom = bottom
    }

    func lift(for note: String) {
        guard self.note == note else { return }
        self.note = nil
        bottom = nil
    }
}

extension EnvironmentValues {
    /// The pane the page is drawn in; `nil` outside the Notes detail column.
    @Entry var notesPaneCover: NotesPaneCover?
}

enum NotesPaneFocusAccent {
    static let thickness: CGFloat = 2

    /// The accent's top, from the pane's top: the band's bottom edge, held at
    /// the pane's top once the band has scrolled off it.
    static func offset(bandBottom: CGFloat?, paneTop: CGFloat) -> CGFloat {
        guard let bandBottom else { return 0 }
        return max(0, bandBottom - paneTop)
    }
}

private struct NotesPaneFocusAccentLine: View {
    let cover: NotesPaneCover

    var body: some View {
        GeometryReader { pane in
            Rectangle()
                .fill(Tokens.Tint.base.color)
                .frame(height: NotesPaneFocusAccent.thickness)
                .offset(y: NotesPaneFocusAccent.offset(
                    bandBottom: cover.bottom, paneTop: pane.frame(in: .global).minY
                ))
        }
        .accessibilityHidden(true)
    }
}

extension View {
    /// The focused pane's accent, drawn over the pane.
    func notesPaneFocusAccent(_ focused: Bool, cover: NotesPaneCover) -> some View {
        overlay(alignment: .top) {
            if focused { NotesPaneFocusAccentLine(cover: cover) }
        }
    }

    /// Reports the band's bottom edge to the pane the page is drawn in.
    func reportsPaneCoverBottom(noteId: String) -> some View {
        modifier(ReportsPaneCoverBottom(noteId: noteId))
    }
}

private struct ReportsPaneCoverBottom: ViewModifier {
    let noteId: String
    @Environment(\.notesPaneCover) private var pane

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: {
                pane?.place($0, for: noteId)
            }
            .onDisappear { pane?.lift(for: noteId) }
    }
}
