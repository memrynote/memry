import Foundation

// Spec 006. Every sentence Settings shows. Wording mirrors desktop
// `packages/i18n/src/locales/en/settings.json` where a key exists; the rest is
// new copy, logged in spec 006 §6. Footers follow what actually syncs (F2/F3):
// "Shared with your other devices" only on synced fields.
enum SettingsCopy {
    static let title = String(localized: "Settings")
    static let moreTitle = String(localized: "More")
    static let shared = String(localized: "Shared with your other devices.")
    static let thisDevice = String(localized: "This \(ThisDevice.noun).")
    static let cancel = String(localized: "Cancel")
    static let done = String(localized: "Done")
    static let loading = String(localized: "Loading settings...")

    // Root groups
    static let general = String(localized: "General")
    static let appearance = String(localized: "Appearance")
    static let features = String(localized: "Features")
    static let modules = String(localized: "Modules")
    static let content = String(localized: "Content", comment: "Settings group heading")
    static let data = String(localized: "Data", comment: "Settings group heading")
    static let journal = String(localized: "Journal")
    static let tasks = String(localized: "Tasks")
    static let inbox = String(localized: "Inbox")
    static let templates = String(localized: "Templates")
    static let tags = String(localized: "Tags")
    static let properties = String(localized: "Properties")
    static let vaults = String(localized: "Vaults")
    static let about = String(localized: "About")
    static func featuresOn(_ count: Int) -> String { String(localized: "\(count) on") }

    // Account card and status
    static let account = String(localized: "Account")
    static let endToEnd = String(localized: "End-to-end encrypted")
    static let syncGroup = String(localized: "Sync")
    static let status = String(localized: "Status", comment: "Row label: sync status")
    static let syncNow = String(localized: "Sync now")
    static let recoveryKeySetupNeeded = String(localized: "Recovery key setup needed")
    static let syncUnlockNeeded = String(localized: "Sync locked")
    static let setUpRecoveryKey = String(localized: "Set up recovery key")
    static let unlockSyncAction = String(localized: "Unlock sync")
    static let linkNeedsRecoveryKey = String(localized: "Set up your recovery key before linking another device.")
    static let linkNeedsUnlock = String(
        localized: "Unlock sync on this \(ThisDevice.noun) before linking another device."
    )
    static let syncing = String(localized: "Syncing…")
    static let synced = String(localized: "Synced")
    static let neverSynced = String(localized: "Not synced yet")
    static let offline = String(localized: "Offline")
    static func syncedAgo(_ ago: String) -> String { String(localized: "Synced · \(ago)") }
    static func pending(_ count: Int) -> String {
        count == 1 ? String(localized: "1 change waiting") : String(localized: "\(count) changes waiting")
    }
    static let downloadAttachments = String(localized: "Download attachments")
    static let downloadAlways = String(localized: "Always", comment: "Option: download attachments always")
    static let downloadWifi = String(localized: "On Wi-Fi")
    static let downloadNever = String(localized: "Never", comment: "Option: never download attachments")
    static let downloadFooter = String(localized: "This \(ThisDevice.noun). An attachment you open always downloads.")
    static let storage = String(localized: "Storage")
    static let devices = String(localized: "Devices")
    static func storageLine(_ used: String, _ limit: String) -> String { String(localized: "\(used) of \(limit)") }

    // Storage
    static func usedOf(_ limit: String) -> String { String(localized: "of \(limit) used") }
    static let notes = String(localized: "Notes")
    static let attachments = String(localized: "Attachments")
    static let editHistory = String(localized: "Edit history (CRDT)")
    static let other = String(localized: "Other", comment: "Storage category")
    static func planLimits(plan: String, maxFile: String, vaults: Int64, days: Int64) -> String {
        vaults > 0
            ? String(localized: "\(plan) plan: \(maxFile) max file, \(vaults) vaults, \(days) days of history.")
            : String(localized: "\(plan) plan: \(maxFile) max file, unlimited vaults, \(days) days of history.")
    }
    static let nearLimit = String(localized: "Notes near the sync limit")
    static func notSyncing(_ size: String) -> String { String(localized: "Not syncing · \(size)") }
    static func approaching(_ size: String) -> String { String(localized: "Approaching the limit · \(size)") }
    static func limitFooter(_ max: String) -> String {
        String(localized: "Notes larger than \(max) stop syncing. Split them into smaller notes to keep them in sync.")
    }
    static let noLargeNotes = String(localized: "Every note is well under the sync limit.")

    // Devices
    static let thisDeviceGroup = String(localized: "This device")
    static let otherDevices = String(localized: "Other devices")
    static let thisDeviceLabel = String(localized: "This device")
    static func lastSeen(_ ago: String) -> String { String(localized: "Last seen \(ago)") }
    static let neverSeen = String(localized: "Not seen yet")
    static let devicesFooter = String(localized: "Long press to rename. Swipe left to revoke.")
    static let linkNewDevice = String(localized: "Link new device")
    static let linkFooter = String(localized: "The new device shows a code; this \(ThisDevice.noun) approves it.")
    static func showMore(_ count: Int) -> String { String(localized: "Show \(count) more") }
    static let renameDevice = String(localized: "Rename device")
    static let rename = String(localized: "Rename")
    static func renamedTo(_ name: String) -> String { String(localized: "Renamed to \(name)") }
    static let revoke = String(localized: "Revoke")
    static func revokeTitle(_ name: String) -> String { String(localized: "Revoke “\(name)”?") }
    static let revokeMessage = String(
        localized: "It is signed out and stops syncing. Notes already on it stay there until it is linked again."
    )
    static let revokeDevice = String(localized: "Revoke device")
    static let linkInstruction = String(localized: "On the new device, choose Link this device and scan this code.")
    static let orEnterCode = String(localized: "Or paste the code")
    static let copyCode = String(localized: "Copy code")
    static func expiresIn(_ time: String) -> String { String(localized: "Expires in \(time)") }
    static let linkWaiting = String(localized: "When it scans, this \(ThisDevice.noun) asks you to approve.")
    static let linkExpired = String(localized: "This code expired. Close and start again.")
    static let approveTitle = String(localized: "Approve this device?")
    static func approveMessage(_ code: String) -> String {
        String(localized: "Check that the new device shows \(code). Approving gives it the key to your notes.")
    }
    static let approve = String(localized: "Approve")
    static let linked = String(localized: "Linked just now")

    // Vaults
    static let onThisPhone = String(localized: "On this \(ThisDevice.noun)")
    static let inAccount = String(localized: "In your account")
    static let openVault = String(localized: "Open", comment: "Button: open the vault")
    static let currentVault = String(localized: "Current", comment: "Badge: the vault open now")
    static let download = String(localized: "Download", comment: "Button: download the vault")
    static let unnamedVault = String(localized: "Unnamed vault")
    static func vaultsFooter(_ max: Int64?) -> String {
        if let max {
            return String(
                localized: "Swipe left to delete a vault from your account. Your plan includes \(max) vaults."
            )
        }
        return String(localized: "Swipe left to delete a vault from your account.")
    }
    static func deleteVaultTitle(_ name: String) -> String { String(localized: "Delete “\(name)” from your account?") }
    static let deleteVaultMessage = String(
        localized: """
            Its items are removed from the server and from every device that has not opened it. This cannot be undone.
            """
    )
    static let deleteFromAccount = String(localized: "Delete from account")
    static let deleteCurrentVaultMessage = String(
        localized: """
            This \(ThisDevice.noun) opens another vault first. Its items are removed from the server and from \
            every device that has not opened it. This cannot be undone.
            """
    )
    static func openAndDelete(_ name: String) -> String { String(localized: "Open “\(name)” and delete") }

    // General
    static let language = String(localized: "Language")
    static let languageFooter = String(
        localized: "Takes effect the next time memrynote opens. Shared with your other devices."
    )
    static let dateAndTime = String(localized: "Date and time")
    static let timeFormat = String(localized: "Time Format")
    static let dateFormat = String(localized: "Date Format")
    static let system = String(localized: "System", comment: "Option: follow the system setting")
    static let hour12 = String(localized: "12-hour")
    static let hour24 = String(localized: "24-hour")
    static let weekStarts = String(localized: "Week starts on")
    static let sunday = String(localized: "Sunday")
    static let monday = String(localized: "Monday")
    static let editing = String(localized: "Editing")
    static let newNotesGoTo = String(localized: "New notes go to")
    static let vaultRoot = String(localized: "Vault root")
    static let folders = String(localized: "Folders")
    static let newNotesFooter = String(localized: "This \(ThisDevice.noun). New notes from the + button land here.")
    static let checkSpelling = String(localized: "Check spelling")
    static let editorWidth = String(localized: "Editor width")
    static let editorWidthNormal = String(localized: "Normal", comment: "Option: normal editor width")
    static let editorWidthFull = String(localized: "Full width")
    static let privacy = String(localized: "Privacy")
    static let usageMetrics = String(localized: "Share Anonymous Usage Metrics")
    static let widgetContent = String(localized: "Show Content in Widgets")
    static let widgetContentFooter = String(
        localized: "When off, widgets show counts only and Memry keeps no titles outside your vault."
    )
    static let handoff = String(localized: "Handoff between devices")
    static let privacyFooter = String(
        localized: """
            This \(ThisDevice.noun). Off stops this \(ThisDevice.noun) offering the open note, day or task to your \
            other devices; it still opens what they hand off. Handoff shares which item is open, never its text. \
            Metrics never include note content, titles or tags.
            """
    )

    // Appearance
    static let colorMode = String(localized: "Color Mode")
    static let warm = String(localized: "Warm", comment: "Color mode name")
    static let white = String(localized: "White", comment: "Color mode name")
    static let dark = String(localized: "Dark", comment: "Color mode name")
    static let accentColor = String(localized: "Accent Color")
    static let customColor = String(localized: "Custom Color")
    static let typography = String(localized: "Typography")
    static let font = String(localized: "Font")
    static let builtIn = String(localized: "Built-in")
    static let appearanceFooter = String(
        localized: "Text size follows iOS Dynamic Type. Shared with your other devices."
    )
    static let fontFooter = String(
        localized: "Used in notes and journal entries. Menus and lists keep the system font."
    )

    // Features
    static let home = String(localized: "Home", comment: "Name of the Home tab")
    static let featuresFooter = String(
        localized: """
            Tap Edit to change the tab order; tabs that do not fit the bar sit under Menu. Off hides the module on \
            this \(ThisDevice.noun). Nothing is deleted and sync keeps running. Notes and Menu are always on.
            """
    )
    static let keepOne = String(localized: "Keep at least one on.")

    // About
    static func version(_ version: String, _ build: String) -> String {
        String(localized: "Version \(version) (\(build))")
    }
    static let loveMemry = String(localized: "Love memrynote?")
    static let starGitHub = String(localized: "Star us on GitHub")
    static let privacyPolicy = String(localized: "Privacy policy")
    static let terms = String(localized: "Terms", comment: "Link: terms of service")
    static let licenses = String(localized: "Open-source licenses")
    static let licensesBody = String(
        localized: """
            memrynote on iOS is built on SwiftUI, UniFFI, libsodium, SQLite and Yrs. Each keeps its own license.
            """
    )

    // Toasts and errors
    static let saved = String(localized: "Saved", comment: "Toast: the setting was saved")
}
