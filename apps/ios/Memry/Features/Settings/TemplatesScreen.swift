import MemryCore
import SwiftUI

// Spec 006 ST60 / ST61, artboards 19 / 19a / 20 / 20a. Built-in templates
// (read-only, duplicate only) and the vault's own (edit, duplicate, delete).
// The editor edits title, icon, tags and the body; notes made from a template
// are never changed by editing or deleting it.
struct TemplatesScreen: View {
    @State private var model: TemplatesListModel
    @State private var deleting: TemplateItem?
    @State private var duplicating: TemplateItem?
    @State private var draftName = ""
    @State private var creating = false
    @Environment(TasksRouter.self) private var router

    init(context: SettingsContext) {
        _model = State(initialValue: TemplatesListModel(context: context))
    }

    var body: some View {
        List {
            if let failure = model.failure { Section { ErrorNotice(error: failure, code: nil) } }
            Section(TemplatesCopy.builtIn) {
                ForEach(model.templates.filter(\.isBuiltIn), id: \.id) { row($0) }
            }
            Section {
                ForEach(model.templates.filter { !$0.isBuiltIn }, id: \.id) { template in
                    NavigationLink(value: SettingsRoute.template(template.id)) { label(template) }
                        .contextMenu { menu(template) }
                        // Tinted, not `role: .destructive`: a destructive swipe
                        // removes the row, and the confirmation on it with it.
                        .swipeActions { Button(TemplatesCopy.delete) { deleting = template }.tint(.red) }
                        // On the row, so the popover points at it on iPad.
                        .confirmationDialog(TemplatesCopy.deleteTitle(template.name),
                                            isPresented: Binding(get: { deleting?.id == template.id }, set: { if !$0 { deleting = nil } }),
                                            titleVisibility: .visible) {
                            Button(TemplatesCopy.deleteAction, role: .destructive) {
                                deleting = nil
                                Task { await model.delete(template) }
                            }
                        } message: {
                            Text(TemplatesCopy.deleteMessage)
                        }
                }
            } header: {
                Text(TemplatesCopy.mine)
            } footer: {
                SettingsFooter(TemplatesCopy.footer)
            }
        }
        .settingsList()
        .navigationTitle(SettingsCopy.templates)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(TemplatesCopy.new, systemImage: "plus") {
                    draftName = ""
                    creating = true
                }
                .accessibilityIdentifier("settings.templates.new")
            }
        }
        .overlay(alignment: .bottom) { SettingsToast(text: $model.notice) }
        .task { await model.load() }
        .alert(TemplatesCopy.new, isPresented: $creating) {
            TextField(TemplatesCopy.namePlaceholder, text: $draftName)
            Button(SettingsCopy.cancel, role: .cancel) {}
            Button(TemplatesCopy.create) { Task { await create() } }
        }
        .alert(TemplatesCopy.duplicateTitle, isPresented: Binding(get: { duplicating != nil }, set: { if !$0 { duplicating = nil } })) {
            TextField(TemplatesCopy.namePlaceholder, text: $draftName)
            Button(SettingsCopy.cancel, role: .cancel) {}
            Button(TemplatesCopy.duplicate) { let source = duplicating; Task { await duplicate(source) } }
        } message: {
            Text(TemplatesCopy.duplicateMessage)
        }
    }

    private func row(_ template: TemplateItem) -> some View {
        label(template).contextMenu { menu(template) }
    }

    private func label(_ template: TemplateItem) -> some View {
        SettingsRowLabel(
            title: [ProjectIconValue.emoji(template.icon), template.name].compactMap(\.self).joined(separator: " "),
            detail: template.isBuiltIn ? TemplatesCopy.builtIn : template.modifiedAt.flatMap(TemplatesCopy.edited)
        )
        .accessibilityIdentifier("settings.template.\(template.name)")
    }

    @ViewBuilder
    private func menu(_ template: TemplateItem) -> some View {
        if !template.isBuiltIn {
            Button(TemplatesCopy.edit, systemImage: "pencil") {
                router.settingsPath.append(SettingsRoute.template(template.id))
            }
        }
        Button(TemplatesCopy.duplicate, systemImage: "plus.square.on.square") {
            draftName = TemplatesCopy.copyName(template.name)
            duplicating = template
        }
        if !template.isBuiltIn {
            Button(TemplatesCopy.delete, systemImage: "trash", role: .destructive) { deleting = template }
        }
    }

    private func create() async {
        if let id = await model.create(name: draftName) {
            router.settingsPath.append(SettingsRoute.template(id))
        }
    }

    private func duplicate(_ source: TemplateItem?) async {
        guard let source else { return }
        let name = draftName
        duplicating = nil
        await model.duplicate(source, name: name)
    }
}

/// The list's rows and each write's outcome. A refused write (a taken name, a
/// name over 200 characters) sets `failure`, which the list shows above its rows
/// until the next successful write or load.
@MainActor
@Observable
final class TemplatesListModel {
    let context: SettingsContext
    private(set) var templates: [TemplateItem] = []
    var failure: UserFacingError?
    var notice: String?

    init(context: SettingsContext) {
        self.context = context
    }

    func load() async {
        switch await context.read({ try $0.templateList() }) {
        case let .success(list):
            templates = list
            failure = nil
        case let .failure(error): failure = error
        }
    }

    /// The new template's id, or `nil` with `failure` set.
    func create(name: String) async -> String? {
        switch await context.run({ try $0.createTemplate(name: name) }) {
        case let .success(id):
            await load()
            return id
        case let .failure(error):
            failure = error
            return nil
        }
    }

    func duplicate(_ source: TemplateItem, name: String) async {
        let result = await context.run({ try $0.duplicateTemplate(id: source.id, name: name) })
        await load()
        switch result {
        case .success: notice = TemplatesCopy.duplicated
        case let .failure(error): failure = error
        }
    }

    func delete(_ template: TemplateItem) async {
        let result = await context.run({ try $0.deleteTemplate(id: template.id) })
        await load()
        switch result {
        case .success: notice = TemplatesCopy.deleted
        case let .failure(error): failure = error
        }
    }
}

/// Artboard 20: title, icon, tags and body. Saves on Done and on leaving.
struct TemplateEditorScreen: View {
    let context: SettingsContext
    let templateId: String
    @State private var draft: TemplateDraft?
    @State private var saved: TemplateDraft?
    @State private var tagsText = ""
    @State private var failure: UserFacingError?

    var body: some View {
        Form {
            if let failure { Section { ErrorNotice(error: failure, code: nil) } }
            if draft != nil {
                Section {
                    TextField(TemplatesCopy.namePlaceholder, text: field(\.name))
                        .font(Tokens.Typography.heading.font)
                        .accessibilityIdentifier("settings.template.name")
                    TextField(TemplatesCopy.icon, text: iconField)
                    TextField(TemplatesCopy.tags, text: $tagsText)
                        .textInputAutocapitalization(.never)
                        .accessibilityIdentifier("settings.template.tags")
                }
                Section {
                    TextEditor(text: field(\.content))
                        .font(TypeRole(.body, design: .monospaced).font)
                        .frame(minHeight: 240)
                        .accessibilityIdentifier("settings.template.body")
                } footer: {
                    SettingsFooter(TemplatesCopy.editorFooter)
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(draft?.name ?? SettingsCopy.templates)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .onDisappear { Task { await save() } }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(SettingsCopy.done) { Task { await save() } }
            }
        }
    }

    private func field(_ key: WritableKeyPath<TemplateDraft, String>) -> Binding<String> {
        Binding(get: { draft?[keyPath: key] ?? "" }, set: { draft?[keyPath: key] = $0 })
    }

    private var iconField: Binding<String> {
        Binding(get: { ProjectIconValue.emoji(draft?.icon) ?? "" },
                set: { draft?.icon = ProjectIconValue.saved(stored: draft?.icon, typed: $0) })
    }

    private func load() async {
        guard case let .success(list) = await context.read({ try $0.templateList() }),
              let item = list.first(where: { $0.id == templateId }) else { return }
        let loaded = TemplateDraft(name: item.name, description: item.description, icon: item.icon, tags: item.tags, content: item.content)
        draft = loaded
        saved = loaded
        tagsText = item.tags.joined(separator: ", ")
    }

    private func save() async {
        guard var draft else { return }
        draft.tags = tagsText.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard draft != saved else { return }
        let id = templateId
        let value = draft
        switch await context.run({ try $0.updateTemplate(id: id, draft: value) }) {
        case .success: saved = value
        case let .failure(error): failure = error
        }
    }
}

/// Desktop `settings.json` `templates.*` wording.
enum TemplatesCopy {
    static let builtIn = String(localized: "Built-in")
    static let mine = String(localized: "My Templates")
    static let new = String(localized: "New Template")
    static let create = String(localized: "Create")
    static let edit = String(localized: "Edit", comment: "Button: edit the template")
    static let duplicate = String(localized: "Duplicate", comment: "Button: duplicate the template")
    static let delete = String(localized: "Delete")
    static let namePlaceholder = String(localized: "Template name")
    static let icon = String(localized: "Icon")
    static let tags = String(localized: "Tags, separated by commas")
    static let footer = String(
        localized: "Long press for Edit, Duplicate, Delete. Built-in templates can be duplicated, not edited."
    )
    static let editorFooter = String(
        localized: """
            Title, icon and tags become the defaults for notes made from this template. Shared with your other \
            devices.
            """
    )
    static func edited(_ iso: String) -> String? {
        guard let date = ISO8601DateFormatter.memryFractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return nil }
        return String(localized: "Edited \(SettingsLabels.relative(date))")
    }
    static func copyName(_ name: String) -> String { String(localized: "\(name) (Copy)") }
    static let duplicateTitle = String(localized: "Duplicate Template")
    static let duplicateMessage = String(localized: "Enter a name for the new template copy.")
    static let duplicated = String(localized: "Template duplicated")
    static func deleteTitle(_ name: String) -> String { String(localized: "Delete “\(name)”?") }
    static let deleteMessage = String(localized: "Notes already made from it are not changed.")
    static let deleteAction = String(localized: "Delete template")
    static let deleted = String(localized: "Template deleted")
}

extension ISO8601DateFormatter {
    static var memryFractional: ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }
}
