import Foundation
import Testing

@testable import Memry

// #4921. The widget fixture writes only into a vault it created itself: a
// developer who passes `-MEMRY_WIDGET_FIXTURE YES` on a device that already
// holds a local vault must not get fixture tasks and notes in it.

private func isolatedDefaults() -> UserDefaults {
    UserDefaults(suiteName: "widget-fixture-\(UUID().uuidString)")!
}

@Suite("Widget fixture")
struct WidgetFixtureTests {
    @Test("an existing local vault is never filled")
    func existingVaultIsLeftAlone() {
        let defaults = isolatedDefaults()
        let existing = LocalVaultStore(defaults: defaults).create()

        WidgetFixture.createVault(defaults: defaults)

        #expect(LocalVaultStore(defaults: defaults).id == existing)
        #expect(!WidgetFixture.fills(existing, defaults: defaults))
        #expect(!defaults.bool(forKey: "onboarding.welcomeSeen"))
    }

    @Test("the vault the fixture created is filled once")
    func createdVaultIsFilledOnce() throws {
        let defaults = isolatedDefaults()

        WidgetFixture.createVault(defaults: defaults)

        let created = try #require(LocalVaultStore(defaults: defaults).id)
        #expect(WidgetFixture.fills(created, defaults: defaults))
        #expect(!WidgetFixture.fills("another-vault", defaults: defaults))
        defaults.set(created, forKey: WidgetFixture.seededKey)
        #expect(!WidgetFixture.fills(created, defaults: defaults))
    }
}
