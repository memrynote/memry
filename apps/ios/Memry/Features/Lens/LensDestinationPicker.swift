import MemryCore
import SwiftUI

// Lens step 04 (#5977). Destination selector for Lens review sheets: horizontal
// scrollable chips (hiding disabled modules), inline sub-controls for New Note,
// Existing Note, and Journal, with logical layout, 44pt touch targets, Dynamic
// Type, VoiceOver labels, and stable accessibility identifiers.

struct LensDestinationPicker: View {
    @Binding var destination: LensDestination
    let currentNote: (id: String, title: String)?
    let suggestedTitle: String
    let folders: [FolderSummary]
    let notes: [NoteSummary]
    var today: String = LensDestination.defaultJournalDate()
    var defaultFolder: String? = LocalSettings.shared.newNotesFolder
    var isFeatureOn: (AppFeature) -> Bool = { LocalSettings.shared.isOn($0) }

    @State private var draftTitle = ""
    @State private var draftFolder: String?
    @State private var pickedExisting: (id: String, title: String)?
    @State private var pickedDate = ""
    @State private var showingFolderPicker = false
    @State private var showingNotePicker = false
    @State private var showingDatePicker = false
    @State private var seeded = false

    private var kinds: [LensDestination.Kind] {
        LensDestination.Kind.available(hasCurrentNote: currentNote != nil, isFeatureOn: isFeatureOn)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            Text(LensCopy.destinationHeading)
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Tokens.Space.small) {
                    ForEach(kinds) { chip(for: $0) }
                }
            }
            subControls
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear { seedDraftsIfNeeded() }
        .sheet(isPresented: $showingFolderPicker) { folderSheet }
        .sheet(isPresented: $showingNotePicker) { noteSheet }
        .sheet(isPresented: $showingDatePicker) { dateSheet }
    }

    private func chip(for kind: LensDestination.Kind) -> some View {
        let isSelected = destination.kind == kind
        return Button { select(kind) } label: {
            HStack(spacing: Tokens.Space.tight) {
                Image(systemName: kind.systemImage)
                    .font(Tokens.Typography.supporting.font)
                    .accessibilityHidden(true)
                Text(kind.title)
                    .font(Tokens.Typography.supporting.font.weight(.medium))
            }
            .foregroundStyle(isSelected ? Tokens.Canvas.background.color : Tokens.Text.primary.color)
            .padding(.horizontal, Tokens.Space.medium)
            .padding(.vertical, Tokens.Space.tight)
            .frame(minHeight: Tokens.Size.minimumHitArea)
            .background(isSelected ? Tokens.Text.primary.color : Tokens.Canvas.surface.color, in: .capsule)
            .overlay {
                if !isSelected {
                    Capsule().strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(kind.accessibilityIdentifier)
    }

    @ViewBuilder
    private var subControls: some View {
        switch destination {
        case let .currentNote(_, title):
            currentNoteSummary(title: title)
        case .newNote:
            newNoteControls
        case let .existingNote(id, title):
            existingNoteControl(hasSelection: !id.isEmpty, title: title)
        case let .journal(date):
            journalControls(date: date)
        case .inbox:
            Text(LensCopy.inboxSummary)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityIdentifier("lens.destination.inbox.summary")
        }
    }

    private func currentNoteSummary(title: String) -> some View {
        HStack(spacing: Tokens.Space.small) {
            Image(systemName: "doc.text")
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityHidden(true)
            Text(title.isEmpty ? LensCopy.untitledNote : title)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(2)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.Space.medium)
        .padding(.vertical, Tokens.Space.tight)
        .frame(minHeight: Tokens.Size.minimumHitArea)
        .background(Tokens.Canvas.surface.color, in: RoundedRectangle(cornerRadius: Tokens.Radius.control))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("lens.destination.currentNote.summary")
    }

    private var newNoteControls: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            TextField(LensCopy.newNoteTitlePlaceholder, text: titleBinding)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .padding(.horizontal, Tokens.Space.medium)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .background(Tokens.Canvas.surface.color, in: RoundedRectangle(cornerRadius: Tokens.Radius.control))
                .overlay {
                    RoundedRectangle(cornerRadius: Tokens.Radius.control)
                        .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                }
                .accessibilityLabel(LensCopy.newNoteTitlePlaceholder)
                .accessibilityIdentifier("lens.destination.newNote.title")

            Button { showingFolderPicker = true } label: {
                HStack(spacing: Tokens.Space.small) {
                    Image(systemName: "folder").foregroundStyle(Tokens.Text.secondary.color).accessibilityHidden(true)
                    Text(LensCopy.folderLabel).font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    Spacer(minLength: Tokens.Space.small)
                    Text(folderDisplayName).font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.primary.color).lineLimit(1)
                    Image(systemName: "chevron.forward").font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.tertiary.color).accessibilityHidden(true)
                }
                .padding(.horizontal, Tokens.Space.medium)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .background(Tokens.Canvas.surface.color, in: RoundedRectangle(cornerRadius: Tokens.Radius.control))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(LensCopy.folderLabel), \(folderDisplayName)")
            .accessibilityIdentifier("lens.destination.newNote.folder")
        }
    }

    private func existingNoteControl(hasSelection: Bool, title: String) -> some View {
        let label = hasSelection ? (title.isEmpty ? LensCopy.untitledNote : title) : LensCopy.chooseNotePlaceholder
        return Button { showingNotePicker = true } label: {
            HStack(spacing: Tokens.Space.small) {
                Image(systemName: "doc.text").foregroundStyle(Tokens.Text.secondary.color).accessibilityHidden(true)
                Text(label).font(Tokens.Typography.body.font)
                    .foregroundStyle(hasSelection ? Tokens.Text.primary.color : Tokens.Text.secondary.color)
                    .lineLimit(2)
                Spacer(minLength: Tokens.Space.small)
                Image(systemName: "chevron.forward").font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.tertiary.color).accessibilityHidden(true)
            }
            .padding(.horizontal, Tokens.Space.medium)
            .padding(.vertical, Tokens.Space.tight)
            .frame(minHeight: Tokens.Size.minimumHitArea)
            .background(Tokens.Canvas.surface.color, in: RoundedRectangle(cornerRadius: Tokens.Radius.control))
            .overlay {
                RoundedRectangle(cornerRadius: Tokens.Radius.control)
                    .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityHint("Opens the note picker")
        .accessibilityIdentifier("lens.destination.existingNote.picker")
    }

    private func journalControls(date: String) -> some View {
        let isToday = date == today
        return HStack(spacing: Tokens.Space.small) {
            Button {
                pickedDate = today
                destination = .journal(date: today)
            } label: {
                Text(LensCopy.today)
                    .font(Tokens.Typography.supporting.font.weight(.medium))
                    .foregroundStyle(isToday ? Tokens.Canvas.background.color : Tokens.Text.primary.color)
                    .padding(.horizontal, Tokens.Space.medium)
                    .frame(minHeight: Tokens.Size.minimumHitArea)
                    .background(isToday ? Tokens.Text.primary.color : Tokens.Canvas.surface.color, in: .capsule)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isToday ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("lens.destination.journal.today")

            Button { showingDatePicker = true } label: {
                HStack(spacing: Tokens.Space.tight) {
                    Image(systemName: "calendar").accessibilityHidden(true)
                    Text(isToday ? LensCopy.pickDate : date).font(Tokens.Typography.supporting.font.weight(.medium))
                }
                .foregroundStyle(isToday ? Tokens.Text.primary.color : Tokens.Canvas.background.color)
                .padding(.horizontal, Tokens.Space.medium)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .background(isToday ? Tokens.Canvas.surface.color : Tokens.Text.primary.color, in: .capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isToday ? LensCopy.pickDate : "Journal date \(date)")
            .accessibilityIdentifier("lens.destination.journal.pickDate")

            Spacer(minLength: 0)
        }
    }

    private var folderSheet: some View {
        NavigationStack {
            List {
                folderRow(label: LensCopy.vaultRoot, path: nil, systemImage: "tray")
                ForEach(folders, id: \.path) { folderRow(label: $0.path, path: $0.path, systemImage: "folder") }
            }
            .navigationTitle(LensCopy.chooseFolderTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(LensCopy.cancel) { showingFolderPicker = false }
                }
            }
        }
    }

    private func folderRow(label: String, path: String?, systemImage: String) -> some View {
        let isSelected = effectiveFolder == path
        return Button {
            draftFolder = path ?? ""
            destination = .newNote(title: draftTitle, folderPath: path ?? "")
            showingFolderPicker = false
        } label: {
            HStack(spacing: Tokens.Space.small) {
                Label(label, systemImage: systemImage).foregroundStyle(Tokens.Text.primary.color)
                Spacer(minLength: Tokens.Space.small)
                if isSelected {
                    Image(systemName: "checkmark").foregroundStyle(Tokens.Text.primary.color).accessibilityHidden(true)
                }
            }
            .frame(minHeight: Tokens.Size.minimumHitArea)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private var noteSheet: some View {
        LensExistingNoteSheet(notes: notes) { picked in
            pickedExisting = (picked.id, picked.title)
            destination = .existingNote(id: picked.id, title: picked.title)
        }
    }

    private var dateSheet: some View {
        let current = if case let .journal(date) = destination { date } else { today }
        return JournalGoToDateSheet(date: current, today: today) { picked in
            pickedDate = picked
            destination = .journal(date: picked)
        }
    }

    private var titleBinding: Binding<String> {
        Binding(
            get: { if case let .newNote(title, _) = destination { return title }; return draftTitle },
            set: { updated in draftTitle = updated; destination = .newNote(title: updated, folderPath: draftFolder) }
        )
    }

    private var effectiveFolder: String? {
        let raw: String? = if case let .newNote(_, folderPath) = destination { folderPath } else { draftFolder }
        switch raw {
        case let .some(path) where path.isEmpty: return nil
        case let .some(path): return path
        case .none: return defaultFolder
        }
    }

    private var folderDisplayName: String { effectiveFolder ?? LensCopy.vaultRoot }

    private func seedDraftsIfNeeded() {
        guard !seeded else { return }
        seeded = true
        if case let .newNote(title, folder) = destination {
            draftTitle = title.isEmpty ? suggestedTitle : title
            draftFolder = folder
        } else {
            draftTitle = suggestedTitle
            draftFolder = defaultFolder
        }
        if case let .existingNote(id, title) = destination, !id.isEmpty { pickedExisting = (id, title) }
        if case let .journal(date) = destination { pickedDate = date } else { pickedDate = today }
    }

    private func select(_ kind: LensDestination.Kind) {
        seedDraftsIfNeeded()
        switch kind {
        case .currentNote:
            if let currentNote { destination = .currentNote(id: currentNote.id, title: currentNote.title) }
        case .newNote:
            destination = .newNote(title: draftTitle, folderPath: draftFolder)
        case .existingNote:
            if let pickedExisting {
                destination = .existingNote(id: pickedExisting.id, title: pickedExisting.title)
            } else {
                destination = .existingNote(id: "", title: "")
                showingNotePicker = true
            }
        case .journal:
            destination = .journal(date: pickedDate.isEmpty ? today : pickedDate)
        case .inbox:
            destination = .inbox
        }
    }
}

/// Searchable vault note list for picking an `.existingNote` destination.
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
