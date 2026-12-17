import Foundation
import MemryCore
import Testing

@testable import Memry

// Spec 006 ST22 / ST43 / ST44: the synced-settings store over the real core,
// the device-local store, and the accent's contrast-safe inks.

@MainActor
@Suite("Settings", .serialized)
struct SettingsTests {
    private static func vault() throws -> (Vault, any SettingsProtocol) {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-settings-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let vault = try Vault.open(vaultId: "vault-settings", directory: directory.path)
        return (vault, try vault.settings(store: TaskTestKeychain()))
    }

    private static func payload(_ core: any SettingsProtocol) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: Data(try core.snapshot().utf8)) as? [String: Any] ?? [:]
    }

    @Test func a_theme_write_keeps_fields_this_build_does_not_write() async throws {
        let (_, core) = try Self.vault()
        try core.set(path: "general.minimizeToTray", json: "true")
        try core.set(path: "experimental.agentSidebar", json: "true")
        let store = SettingsStore(core: core)
        await store.load()
        #expect(store.theme == .system)
        await store.setTheme(.dark)
        #expect(store.theme == .dark)
        let payload = try Self.payload(core)
        let general = payload["general"] as? [String: Any]
        #expect(general?["theme"] as? String == "dark")
        #expect(general?["minimizeToTray"] as? Bool == true)
        #expect((payload["experimental"] as? [String: Any])?["agentSidebar"] as? Bool == true)
    }

    @Test func an_unknown_theme_reads_as_system_and_is_left_alone() async throws {
        let (_, core) = try Self.vault()
        try core.set(path: "general.theme", json: "\"sepia\"")
        let store = SettingsStore(core: core)
        await store.load()
        #expect(store.theme == .system)
        #expect(store.themeRaw == "sepia")
    }

    @Test func another_devices_change_shows_after_a_refresh() async throws {
        let (vault, core) = try Self.vault()
        let store = SettingsStore(core: core)
        await store.load()
        let peer = try vault.settings(store: TaskTestKeychain())
        try peer.set(path: "general.accentColor", json: "\"#10b981\"")
        _ = try peer.setWeekdayTemplate(day: 5, templateId: "gratitude-journal")
        await store.refreshIfChanged()
        #expect(store.accentHex == "#10b981")
        #expect(store.journal.weekdayTemplates[5] == "gratitude-journal")
    }

    @Test func a_rail_order_write_syncs_the_whole_list_and_places_the_bar() async throws {
        let (_, core) = try Self.vault()
        let tabs = VaultTabOrder.shared
        let before = tabs.saved
        defer { tabs.update(before) }
        try core.set(path: "sidebar.navCollapsed", json: "true")
        let store = SettingsStore(core: core)
        await store.load()
        let rail = ["home", "calendar", "tasks", "journal", "inbox", "graph"]
        await store.setRailOrder(rail)
        let sidebar = try Self.payload(core)["sidebar"] as? [String: Any]
        #expect(sidebar?["railOrder"] as? [String] == rail)
        #expect(sidebar?["navCollapsed"] as? Bool == true)
        #expect(tabs.saved == rail)
        #expect(store.failure == nil)
    }

    @Test func a_refused_write_puts_the_old_value_back_and_says_why() async throws {
        let store = SettingsStore(core: RefusingSettings())
        await store.load()
        await store.setFont(.serif)
        #expect(store.font == .system)
        #expect(store.failure != nil)
        await store.setReviewReminder(enabled: true, time: "07:30")
        #expect(store.review.enabled == false)
        let before = VaultTabOrder.shared.saved
        await store.setRailOrder(["calendar"] + before)
        #expect(VaultTabOrder.shared.saved == before)
    }

    @Test func weekday_and_review_writes_round_trip() async throws {
        let (_, core) = try Self.vault()
        let store = SettingsStore(core: core)
        await store.load()
        await store.setWeekdayTemplate(day: 3, "tpl")
        await store.setWeekdayTemplate(day: 7, "ignored")
        await store.setReviewReminder(enabled: true, time: "06:45")
        #expect(store.journal.weekdayTemplates[3] == "tpl")
        #expect(store.review == ReviewReminderSettings(enabled: true, time: "06:45"))
        await store.setWeekdayTemplate(day: 3, nil)
        #expect(try core.get(path: "journal.weekdayTemplates.3") == "null")
    }

    @Test func json_strings_escape_quotes() {
        #expect(SettingsStore.jsonString("a\"b") == "\"a\\\"b\"")
        #expect(SettingsStore.jsonString("#f97316") == "\"#f97316\"")
    }

    @Test func the_last_feature_that_is_on_refuses_to_turn_off() throws {
        let defaults = try #require(UserDefaults(suiteName: "settings-\(UUID().uuidString)"))
        let local = LocalSettings(defaults: defaults)
        #expect(local.shippedOn == [.inbox, .journal, .tasks, .calendar])
        // Calendar lives under More: it turns off freely and keeps no tab alive.
        #expect(local.set(.calendar, on: false))
        #expect(local.set(.inbox, on: false))
        #expect(local.set(.journal, on: false))
        #expect(local.set(.tasks, on: false) == false)
        #expect(local.isOn(.tasks))
        #expect(LocalSettings(defaults: defaults).isOn(.inbox) == false)
    }

    @Test func a_free_account_is_not_asked_for_paid_storage() async {
        let session = FakeAuthSession(from: .registered)
        session.scriptBilling(BillingStatus(
            email: "a@b.c", plan: "free", status: "inactive", cadence: nil,
            storageLimit: 0, storageUsed: 0, maxFileSize: 0, maxVaults: 0, versionHistoryDays: 0,
            expiresAt: nil, store: nil, manageUrl: nil, willRenew: nil, appAccountToken: nil,
            canManageBilling: nil
        ))
        let account = AccountModel(session: session, filler: nil)

        await account.load()
        await account.loadStorage()

        #expect(!session.calls.contains(.storage))
        #expect(account.failure == nil)
    }

    /// A sign-out tears the vault's pages down, and SwiftUI runs a pushed
    /// Account page's `.task` once more on the way out. Those calls went out
    /// with no session: two 401s and an `auth.invalidState`, logged as errors.
    @Test func a_signed_out_session_is_not_asked_for_account_settings() async {
        let session = FakeAuthSession(from: .signedOut)
        let account = AccountModel(session: session, filler: nil)

        await account.load()
        await account.loadStorage()
        await account.loadDevices()

        #expect(!session.calls.contains(.storage))
        #expect(account.billing == nil)
        #expect(account.failure == nil)
    }

    @Test func the_accent_keeps_its_ink_readable_in_both_styles() {
        #expect(AccentColor.palette(for: "#f97316").ink.light == AdaptiveColor.RGB(hex: 0xB4_43_09))
        for preset in AccentColor.presets {
            let palette = AccentColor.palette(for: preset.hex)
            let onWhite = AdaptiveColor.RGB.contrast(palette.ink.light, AdaptiveColor.RGB(hex: 0xFF_FF_FF))
            let onDark = AdaptiveColor.RGB.contrast(palette.ink.dark, AdaptiveColor.RGB(hex: 0x12_12_12))
            #expect(onWhite >= 4.5, "\(preset.name) light ink")
            #expect(onDark >= 4.5, "\(preset.name) dark ink")
            let label = AdaptiveColor.RGB.contrast(palette.foreground.light, palette.fill.light)
            #expect(label >= 3, "\(preset.name) label on fill")
        }
        #expect(AccentColor.normalized("10B981") == "#10b981")
        #expect(AccentColor.normalized("#12") == nil)
    }

    // #4375: an iPad draws as an iPad once it reports its form factor. A device
    // listed with none, from before the field or an older server, falls back
    // to its platform.
    @Test func a_device_symbol_follows_the_form_factor_then_the_platform() {
        func device(_ platform: String, _ formFactor: DeviceFormFactor?) -> AccountDevice {
            AccountDevice(id: "d", name: "d", platform: platform, formFactor: formFactor, appVersion: nil,
                          lastSyncAt: nil, createdAt: nil, isCurrent: false)
        }
        #expect(DevicesScreen.symbol(device("ios", .tablet)) == "ipad")
        #expect(DevicesScreen.symbol(device("ios", .phone)) == "iphone")
        #expect(DevicesScreen.symbol(device("ios", nil)) == "iphone")
        #expect(DevicesScreen.symbol(device("macos", nil)) == "laptopcomputer")
    }
}

/// A core that refuses every write, for the revert path.
private final class RefusingSettings: SettingsProtocol, @unchecked Sendable {
    struct Refused: Error {}
    func clear(path _: String) throws { throw StorageError.Invalid(what: "refused") }
    func get(path _: String) throws -> String? { nil }
    func journalTemplates() throws -> JournalTemplateSettings {
        JournalTemplateSettings(defaultTemplate: nil, weekdayTemplates: Array(repeating: nil, count: 7))
    }
    func remove(path _: String) throws { throw StorageError.Invalid(what: "refused") }
    func reviewReminder() throws -> ReviewReminderSettings { ReviewReminderSettings(enabled: false, time: "18:00") }
    func reminderNotifications() throws -> ReminderNotificationSettings {
        ReminderNotificationSettings(notificationsEnabled: true, repeatIntervalMinutes: nil)
    }
    func calendarNotifications() throws -> CalendarNotificationSettings {
        CalendarNotificationSettings(defaultEventReminderMinutes: nil, notifyExternalEvents: false)
    }
    func readwiseStatus() throws -> ReadwiseStatus {
        ReadwiseStatus(connected: false, deviceId: nil, deviceName: nil, rootFolder: "Readwise", lastChangeAt: nil, error: nil)
    }
    func revision() throws -> Int64 { 0 }
    func set(path _: String, json _: String) throws { throw StorageError.Invalid(what: "refused") }
    func setDefaultTemplate(templateId _: String?) throws -> JournalTemplateSettings { throw StorageError.Invalid(what: "refused") }
    func setReviewReminder(enabled _: Bool, time _: String) throws -> ReviewReminderSettings {
        throw StorageError.Invalid(what: "refused")
    }
    func setReminderNotifications(notificationsEnabled _: Bool, repeatIntervalMinutes _: UInt32?) throws -> ReminderNotificationSettings {
        throw StorageError.Invalid(what: "refused")
    }
    func setCalendarNotifications(defaultEventReminderMinutes _: UInt32?, notifyExternalEvents _: Bool) throws -> CalendarNotificationSettings {
        throw StorageError.Invalid(what: "refused")
    }
    func setWeekdayTemplate(day _: UInt8, templateId _: String?) throws -> JournalTemplateSettings {
        throw StorageError.Invalid(what: "refused")
    }
    func snapshot() throws -> String { "{}" }
}
