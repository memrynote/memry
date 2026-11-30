import Foundation
import MemryCore

// #4922. `meta.json`: the module switches and the content switch of this
// device, and the vault's accent and calendar week start, read through the
// core the way the Settings and Calendar screens read them.

struct WidgetMetaExporter: WidgetSnapshotExporter {
    /// Every kind follows the module switches and the accent.
    let kinds = [WidgetKind.quickActions, WidgetKind.quickAction, WidgetKind.tasks, WidgetKind.taskProgress]

    func build(_ context: WidgetExportContext) async throws -> WidgetMeta {
        let (vaultId, accent, weekStart) = try await context.executor.run {
            let settings = try context.vault.settings(store: context.secureStore)
            return (
                context.vault.id(),
                try settings.get(path: SyncedPath.accent),
                try settings.get(path: "calendar.weekStartDay")
            )
        }
        return WidgetMeta(
            vaultId: vaultId,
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
