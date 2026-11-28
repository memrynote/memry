import MemryCore
import SwiftUI

// Lens step 04 (#5977). Searchable vault note list for picking an
// `.existingNote` destination from `LensDestinationPicker`.

struct LensExistingNoteSheet: View {
    let notes: [NoteSummary]
    let onPick: (NoteSummary) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    static func filtered(_ notes: [NoteSummary], query: String) -> [NoteSummary] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return notes }
        return notes.filter {
            $0.title.localizedStandardContains(trimmed)
                || ($0.folderPath?.localizedStandardContains(trimmed) ?? false)
        }
    }

    var body: some View {
        let results = Self.filtered(notes, query: query)
        NavigationStack {
            List(results, id: \.id) { note in
                Button {
                    onPick(note)
                    dismiss()
                } label: {
                    HStack(spacing: Tokens.Space.small) {
                        Group {
                            if let emoji = ProjectIconValue.emoji(note.emoji) {
                                Text(emoji)
                            } else {
                                Image(systemName: "doc.text").foregroundStyle(Tokens.Text.secondary.color)
                            }
                        }
                        .frame(width: Tokens.Space.inset)
                        .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(note.title.isEmpty ? LensCopy.untitledNote : note.title)
                                .font(Tokens.Typography.body.font)
                                .foregroundStyle(Tokens.Text.primary.color)
                                .lineLimit(1)
                            if let folder = note.folderPath, !folder.isEmpty {
                                Text(folder)
                                    .font(Tokens.Typography.caption.font)
                                    .foregroundStyle(Tokens.Text.secondary.color)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            .overlay { if results.isEmpty { ContentUnavailableView.search(text: query) } }
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: LensCopy.searchNotesPrompt
            )
            .navigationTitle(LensCopy.chooseNoteTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(LensCopy.cancel) { dismiss() } } }
        }
    }
}
