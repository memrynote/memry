import Foundation
import MemryCore

// #4922. `meta.json`: the module switches and the content switch of this
// device, and the vault's accent and calendar week start, read through the
// core the way the Settings and Calendar screens read them.

struct WidgetMetaExporter: WidgetSnapshotExporter {
    /// Every kind follows the module switches and the accent.
    let kinds = [
        WidgetKind.quickActions, WidgetKind.quickAction, WidgetKind.tasks, WidgetKind.taskProgress, WidgetKind.upNext,
        WidgetKind.inbox, WidgetKind.month, WidgetKind.journal, WidgetKind.notes, WidgetKind.today,
        WidgetKind.note
    ]

    /// Switches, accent and week start: no vault text.
    let carriesContent = false

    func build(_ context: WidgetExportContext) throws -> WidgetMeta {
        let settings = try context.vault.settings(store: context.secureStore)
        let accent = try settings.get(path: SyncedPath.accent)
        let weekStart = try settings.get(path: "calendar.weekStartDay")
        return WidgetMeta(
            vaultId: context.vault.id(),
            writtenAt: context.now,
            features: context.device.features,
            calendarWeekStartsOn: CalendarStore.weekStartsOn(setting: weekStart),
            accentHex: SettingsStore.accentHex(accent.flatMap(Self.jsonString)),
            showContent: context.device.showContent
        )
    }

    /// A setting's JSON text as the string it holds, or nil for any other value.
    private static func jsonString(_ json: String) -> String? {
        try? JSONDecoder().decode(String.self, from: Data(json.utf8))
    }
}
