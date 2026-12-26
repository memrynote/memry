import MemryCore
import SwiftUI

// Add-to-note sheet for a PDF highlight (Paper F4b):
// - Colored quote header (`source · p. N ↗`)
// - Segmented Link / Quote toggle (defaults to Quote)
// - Searchable notes list with folder subtitle + "+ New note"
// - Primary "+ Add quote" / "+ Add link" action

struct PdfAddToNoteSheet: View {
    let highlight: PdfHighlightRecord
    let onInserted: (PdfCitationReceipt) -> Void
    let onCancel: () -> Void

    @Environment(\.vaultBrowse) private var browse
    @Environment(\.requestVaultSync) private var requestVaultSync

    @State private var mode: PdfCitationMode = .quote
    @State private var query = ""
    @State private var notes: [NoteSummary] = []
    @State private var selectedNoteId: String?
    @State private var isCreatingNewNote = false
    @State private var newNoteTitle = ""
    @State private var isSaving = false
    @State private var failure: UserFacingError?

    private var filteredNotes: [NoteSummary] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let sorted = notes.sorted { ($0.modifiedAt ?? 0) > ($1.modifiedAt ?? 0) }
        guard !needle.isEmpty else { return sorted }
        return sorted.filter { note in
            note.title.localizedStandardContains(needle)
                || (note.folderPath?.localizedStandardContains(needle) == true)
        }
    }

    private var canSubmit: Bool {
        !isSaving && selectedNoteId != nil && browse?.editor != nil
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: Tokens.Space.inset) {
                        quotePreview
                        modePicker
                        searchField
                        notesList
                        if let failure {
                            ErrorNotice(error: failure, code: nil)
                        }
                    }
                    .padding(Tokens.Space.inset)
                }

                Divider().overlay(Tokens.Line.border.color)

                Button {
                    Task { await commit() }
                } label: {
                    HStack(spacing: Tokens.Space.small) {
                        if isSaving {
                            ProgressView()
                                .tint(Tokens.Interaction.actionForeground.color)
                        } else {
                            Image(systemName: "plus")
                        }
                        Text(mode.actionLabel)
                            .font(Tokens.Typography.label.font)
                    }
                    .foregroundStyle(Tokens.Interaction.actionForeground.color)
                    .frame(maxWidth: .infinity, minHeight: Tokens.Size.actionHeight)
                    .background(
                        Tokens.Interaction.actionFill.color.opacity(canSubmit ? 1 : 0.45),
                        in: .rect(cornerRadius: Tokens.Radius.card)
                    )
                }
                .buttonStyle(.plain)
                .disabled(!canSubmit)
                .padding(Tokens.Space.inset)
                .accessibilityIdentifier("pdf.addToNote.submit")
            }
            .background(Tokens.Canvas.background.color)
            .navigationTitle("Add to note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel)
                }
            }
            .task { await loadNotes() }
            .alert("New note", isPresented: $isCreatingNewNote) {
                TextField("Title", text: $newNoteTitle)
                Button("Create") {
                    let title = newNoteTitle
                    Task { await createAndSelectNote(titled: title) }
                }
                Button("Cancel", role: .cancel) {}
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var quotePreview: some View {
        HStack(alignment: .top, spacing: Tokens.Space.medium) {
            RoundedRectangle(cornerRadius: 2)
                .fill(highlight.color.borderColor)
                .frame(width: 3)
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                if let quote = highlight.quote, !quote.isEmpty {
                    Text(quote)
                        .font(.system(.body, design: .serif))
                        .foregroundStyle(Tokens.Text.primary.color)
                        .lineLimit(3)
                }
                HStack(spacing: Tokens.Space.tight) {
                    Image(systemName: "doc.richtext")
                        .font(Tokens.Typography.caption.font)
                    Text(PdfCitationInserter.sourceLabel(
                        filename: highlight.sourceFilename, page: highlight.page
                    ))
                    .font(Tokens.Typography.caption.font)
                }
                .foregroundStyle(Tokens.Text.tint.color)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var modePicker: some View {
        Picker(String(localized: "Citation style"), selection: $mode) {
            ForEach(PdfCitationMode.allCases, id: \.self) { option in
                Text(option.label).tag(option)
            }
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("pdf.addToNote.mode")
    }

    private var searchField: some View {
        HStack(spacing: Tokens.Space.small) {
            Image(systemName: "magnifyingglass")
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
                .accessibilityHidden(true)
            TextField(String(localized: "Search notes"), text: $query)
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityIdentifier("pdf.addToNote.search")
        }
        .padding(.horizontal, Tokens.Space.medium)
        .padding(.vertical, Tokens.Space.small)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
    }

    private var notesList: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            ForEach(filteredNotes, id: \.id) { note in
                let isSelected = selectedNoteId == note.id
                Button {
                    selectedNoteId = note.id
                } label: {
                    HStack(spacing: Tokens.Space.medium) {
                        Image(systemName: "doc.text")
                            .font(Tokens.Typography.body.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(note.title.isEmpty ? String(localized: "Untitled note") : note.title)
                                .font(Tokens.Typography.label.font)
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
                        Image(systemName: isSelected ? "return" : "chevron.right")
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(
                                isSelected ? Tokens.Text.primary.color : Tokens.Text.tertiary.color
                            )
                    }
                    .padding(.horizontal, Tokens.Space.medium)
                    .padding(.vertical, Tokens.Space.small)
                    .frame(minHeight: Tokens.Size.minimumHitArea)
                    .background(
                        isSelected ? Tokens.Canvas.surface.color : Color.clear,
                        in: .rect(cornerRadius: Tokens.Radius.card)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: Tokens.Radius.card)
                            .stroke(
                                isSelected ? Tokens.Line.focus.color : Color.clear,
                                lineWidth: Tokens.Size.hairline
                            )
                    )
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier("pdf.addToNote.row.\(note.id)")
            }

            if browse?.writer != nil {
                Button {
                    newNoteTitle = ""
                    isCreatingNewNote = true
                } label: {
                    Label("New note", systemImage: "plus")
                        .font(Tokens.Typography.label.font)
                        .foregroundStyle(Tokens.Text.primary.color)
                        .padding(.horizontal, Tokens.Space.medium)
                        .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("pdf.addToNote.newNote")
            }
        }
    }

    private func loadNotes() async {
        guard let browse else { return }
        if let existing = browse.outline?.allNotes, !existing.isEmpty {
            notes = existing
        } else if let listed = try? await browse.reader.list() {
            notes = listed
        }
        if selectedNoteId == nil {
            selectedNoteId = filteredNotes.first?.id
        }
    }

    private func createAndSelectNote(titled title: String) async {
        guard let browse else { return }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let id = await browse.createNote(in: nil, title: trimmed) else { return }
        await loadNotes()
        selectedNoteId = id
    }

    private func commit() async {
        guard let browse, let editor = browse.editor, let targetId = selectedNoteId else { return }
        let noteTitle = notes.first { $0.id == targetId }?.title ?? ""
        isSaving = true
        failure = nil
        do {
            let receipt = try await PdfCitationInserter.insert(
                highlight: highlight,
                mode: mode,
                intoNote: targetId,
                noteTitle: noteTitle,
                reader: browse.reader,
                editor: editor
            )
            NotificationCenter.default.post(
                name: AnnouncedEdits.bodyChanged,
                object: targetId
            )
            requestVaultSync?()
            isSaving = false
            onInserted(receipt)
        } catch {
            isSaving = false
            failure = ErrorMapping.userFacing(error)
        }
    }
}
