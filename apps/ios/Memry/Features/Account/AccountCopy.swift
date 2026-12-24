import Foundation

// T159's copy. Every sentence a user reads on the way out of an account.
//
// **Three rules were binding while writing these** (`DESIGN.md` §"Error copy,
// in detail" and §"Copy and trust"):
//
//   1. *Explain destructive effects before the confirmation.* The dialog names
//      the three things that go, in the user's words rather than the
//      specification's: keys, the copy of the notes, the downloaded images.
//   2. *A sentence must be true on every screen that can show it*
//      (spec-defect 111). The revoked screen never says a second device did
//      this, because this phone was not told who did — it was told the server
//      refuses it. It also promises no mechanism beyond the one button in front
//      of the user.
//   3. *Never accuse, and never promise what does not exist.* There is no
//      support channel to report this to (spec-defect 94), so none is offered.
enum AccountCopy {
    static let signOut = String(localized: "Sign out")
    static let signingOut = String(localized: "Signing out…")

    static let confirmTitle = String(localized: "Sign out of Memry on this \(ThisDevice.noun)?")
    /// Named effects, not "all local data". A user cannot weigh a phrase that
    /// does not say what it covers.
    static let confirmMessage = String(localized: """
        This \(ThisDevice.noun)'s keys, its copy of your notes, and any images downloaded to it are removed. \
        Your account and the notes in it are not deleted, and you can sign in again here at any time.
        """)

    static let revokedTitle = String(
        localized: "This \(ThisDevice.noun)'s access to your account was turned off."
    )
    /// No accusation and no mechanism. "Turned off for your account" is what
    /// this device actually knows: the server refused it, and it was not told
    /// by whom or why.
    static let revokedBody = String(localized: """
        Memry has removed this \(ThisDevice.noun)'s keys and its copy of your notes. \
        Nothing was deleted from your account — your notes are still there, \
        and signing in again brings them back to this \(ThisDevice.noun).
        """)
    static let revokedAction = String(localized: "Sign in again")

    /// The keys went and some vault content did not.
    ///
    /// Its own sentence rather than the mapped `StorageError`, because the
    /// mapped one ("Memry could not read or write its database. Close Memry and
    /// open it again.") is about a database this app is trying to *use*, and
    /// after a sign-out there is nothing left to use it with. The underlying
    /// code still reaches the log, where it is the diagnostic.
    ///
    /// `.retry` and not `.blocked`: signing out again really does re-run the
    /// removal, because the removal is idempotent. The second sentence names
    /// the two things that work, and both exist.
    static let contentSurvived = UserFacingError(
        code: "account.contentSurvived",
        title: String(
            localized: "You are signed out, but part of this \(ThisDevice.noun)'s copy could not be removed."
        ),
        guidance: String(localized: """
            Your keys are gone, so nothing left behind can be opened. \
            Signing out again removes the rest; deleting Memry from this \(ThisDevice.noun) also removes it.
            """),
        recourse: .retry,
        isUserVisible: true
    )

    /// The core signed out and the keychain kept some of its entries; a locked
    /// phone is the usual reason. It says nothing about the vault content, which
    /// may have failed too. `.blocked`: the account screen offers no sign-out
    /// from `SignedOut`.
    static let keysSurvived = UserFacingError(
        code: "account.keysSurvived",
        title: "You are signed out, but some of this \(ThisDevice.noun)'s keys could not be removed.",
        guidance: "This usually happens while the \(ThisDevice.noun) is locked.",
        recourse: .blocked,
        isUserVisible: true
    )
}
