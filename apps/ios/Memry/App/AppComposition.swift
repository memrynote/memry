/// The process's one composition root (#4934).
///
/// Built on first use, by the shell's first render or by a background entry
/// the system launched with no screen, and never again. Both then reach the
/// same session, keychain, executor and vault handles, so a background open
/// and the shell's open that follows it share one handle.
@MainActor
final class AppComposition {
    static let shared = AppComposition()

    /// The hub's owner (T158).
    let shell = ShellState()
    let startup: AuthStartup

    private init() {
        startup = AuthStartup(emitter: shell.emitter)
    }
}
