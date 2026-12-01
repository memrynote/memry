import Foundation

// #4929. The Note widget's copy, and the gallery's sample card, which holds no
// vault text.

enum NoteWidgetCopy {
    static let name = "Note"
    static let description = "One note you choose: its title and the start of its text."
    static let choose = "Choose a note"
    static let chooseHidden = "Turn on Show Content in Widgets to choose a note"
    static let notLoaded = "Open Memry to load this note"
    static let missing = "This note is no longer available"
    /// The title line with the content switch off, and what VoiceOver reads
    /// where a locked device redacts the title.
    static let hiddenTitle = "Note"

    /// An option of the edit sheet: the emoji and the title.
    static func choiceTitle(_ choice: NotesSnapshot.Choice) -> String {
        let title = choice.title.isEmpty ? NotesWidgetCopy.untitled : choice.title
        guard let emoji = choice.emoji, !emoji.isEmpty else { return title }
        return emoji + " " + title
    }
}

extension NoteCard {
    /// The gallery's preview and the placeholder.
    static let sample = NoteCard(
        noteId: "sample", status: .readable, title: "Weekly review", emoji: "🗓️", folder: "Work",
        modifiedAt: Date(timeIntervalSince1970: 1_800_000_000),
        excerpt: "Wins: shipped the onboarding flow. Next: plan the offsite and book the venue before Friday...",
        vaultId: "sample", showContent: true
    )
}
