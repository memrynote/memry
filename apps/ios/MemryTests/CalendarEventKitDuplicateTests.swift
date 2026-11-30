import Foundation
import MemryCore
import Testing

@testable import Memry

// Spec 007 CL064, #4925. A calendar of this iPhone starts off only when it
// mirrors a Google or CalDAV calendar the user shows: same title, same
// account. EventKit names an account by `EKSource.title` alone.

private func source(
    _ title: String, provider: String = "google", kind: String = "calendar", account: String = "kaan@gmail.com",
    selected: Bool = true, metadata: String? = nil
) -> CalendarSourceRecord {
    CalendarSourceRecord(
        id: "\(provider):\(kind):\(title)", provider: provider, kind: kind, accountId: account, remoteId: title,
        title: title, timezone: nil, color: nil, isPrimary: false, isSelected: selected, isMemryManaged: false,
        syncStatus: "ok", lastSyncedAt: nil, lastError: nil, metadataJson: metadata, archivedAt: nil, syncCursor: nil
    )
}

@Suite("iPhone calendar duplicates")
struct CalendarEventKitDuplicateTests {
    @Test("a shown Google calendar of the same account mirrors the iPhone calendar of its title")
    func sameAccount() {
        let synced = [source("Google account", kind: "account"), source("Work")]

        #expect(CalendarEventKitStore.mirrorsSynced(title: "work", account: "Kaan@gmail.com", synced: synced))
        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Home", account: "kaan@gmail.com", synced: synced))
    }

    @Test("a Google calendar the user hides, or an account row, starts no iPhone calendar off")
    func hiddenOrAccount() {
        let synced = [source("Work", selected: false), source("Home", kind: "account")]

        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Work", account: "kaan@gmail.com", synced: synced))
        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Home", account: "kaan@gmail.com", synced: synced))
    }

    @Test("an iPhone calendar of another account with the same title stays on")
    func otherAccount() {
        let synced = [source("Work")]

        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Work", account: "iCloud", synced: synced))
        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Work", account: "other@gmail.com", synced: synced))
    }

    @Test("a CalDAV calendar mirrors one of the account the user named or signed in as")
    func caldavAccount() {
        let synced = [
            source("Fastmail", provider: "caldav", kind: "account", account: "acc-1",
                   metadata: #"{"serverUrl":"https://caldav.fastmail.com","username":"kaan@fastmail.com"}"#),
            source("Family", provider: "caldav", account: "acc-1")
        ]

        #expect(CalendarEventKitStore.mirrorsSynced(title: "Family", account: "Fastmail", synced: synced))
        #expect(CalendarEventKitStore.mirrorsSynced(title: "Family", account: "kaan@fastmail.com", synced: synced))
        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Family", account: "iCloud", synced: synced))
    }

    /// An account EventKit names "" matches no account, even one whose row
    /// has no title or user name.
    @Test("an iPhone calendar of an unnamed account stays on")
    func unnamedAccount() {
        let synced = [source("", kind: "account", account: "acc-1", metadata: #"{"username":""}"#),
                      source("Work", account: "acc-1")]

        #expect(!CalendarEventKitStore.mirrorsSynced(title: "Work", account: "", synced: synced))
        #expect(CalendarEventKitStore.mirrorsSynced(title: "Work", account: "acc-1", synced: synced))
    }
}
