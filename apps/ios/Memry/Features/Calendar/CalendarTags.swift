import MemryCore
import SwiftUI

struct CalendarTagsRow: View {
    let store: CalendarStore
    @Binding var tags: [String]
    @State private var picking = false
    @State private var query = ""

    private var input: String {
        String(query.trimmingCharacters(in: .whitespacesAndNewlines).drop(while: { $0 == "#" }))
    }

    private var options: [String] {
        let calendar = store.windows.values.flatMap { $0.flatMap(\.tags) }
        let tasks = store.tasks?.ordered.flatMap(\.tags) ?? []
        var seen = Set<String>()
        return (tags + calendar + tasks + [input]).filter {
            !$0.isEmpty && seen.insert(Tokens.Palette.fold($0)).inserted &&
                (input.isEmpty || $0.localizedCaseInsensitiveContains(input))
        }
    }

    var body: some View {
        Button { query = ""; picking = true } label: {
            HStack(spacing: Tokens.Space.small) {
                Text("Tags").foregroundStyle(Tokens.Text.primary.color)
                Spacer()
                Text(tags.map { "#" + $0 }.joined(separator: " ")).lineLimit(2)
                Image(systemName: "chevron.forward").foregroundStyle(Tokens.Text.tertiary.color)
            }
            .frame(minHeight: Tokens.Size.minimumHitArea)
            .contentShape(.rect)
        }
        .accessibilityIdentifier("calendar.tags")
        .sheet(isPresented: $picking) {
            NavigationStack {
                List(options, id: \.self) { tag in
                    Button {
                        if tags.contains(tag) { tags.removeAll { $0 == tag } } else { tags.append(tag) }
                        query = ""
                    } label: {
                        HStack {
                            Text("#" + tag)
                            Spacer()
                            if tags.contains(tag) { Image(systemName: "checkmark") }
                        }
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                    }
                    .accessibilityAddTraits(tags.contains(tag) ? .isSelected : [])
                }
                .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Add a tag")
                .navigationTitle("Tags")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button(CalendarCopy.done) { picking = false } }
                }
            }
        }
    }
}

struct CalendarPrivateTags: View {
    let store: CalendarStore
    let item: CalendarItem
    @State private var tags: [String]?
    @State private var saving = false
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Label("Private", systemImage: "lock")
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            CalendarTagsRow(store: store, tags: Binding(get: { tags ?? item.tags }, set: { tags = $0 }))
            if let tags, tags != item.tags {
                Button(CalendarCopy.save) {
                    Task {
                        saving = true
                        let id = CalendarEventKitStore.shared.annotationIds[item.sourceId] ?? item.sourceId
                        let saved: Void? = await store.write { try $0.setEventTags(id: id, external: true, tags: tags) }
                        saving = false
                        if saved != nil { dismiss() } else { failed = true }
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving)
            }
            if failed { Text(CalendarCopy.couldNotSave) }
        }
        .padding(Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: 12))
    }
}
