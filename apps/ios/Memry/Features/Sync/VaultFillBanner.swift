import MemryCore

// What sits above the vault's contents, split from `VaultFillViewModel.swift`.

extension VaultFillViewModel {
    /// What sits above the vault's contents. Never instead of them.
    enum Banner: Equatable {
        case none
        case failure(UserFacingError)
        /// The run finished, and some of it could not be opened.
        case incomplete(String)
    }

    /// `.checking`, `.filling` and `.draining` show no banner: the run
    /// continues in the background and the vault's contents fill in as it
    /// lands. A closed incomplete notice stays closed (#7287): it has no
    /// retry, so nothing on screen would ever end it.
    var banner: Banner {
        switch phase {
        case .checking, .filling, .draining: .none
        case .filled: incompleteDismissed ? .none : incomplete.map(Banner.incomplete) ?? .none
        case let .failed(error): .failure(error)
        }
    }

    /// Whether the pull left anything behind it.
    ///
    /// `nil` when it did not. One sentence rather than two numbers: a count of
    /// unreadable items is not something a user can act on, and `DESIGN.md`
    /// rejects rendering a figure the reader cannot use.
    var incomplete: String? {
        guard let summary, summary.metadataCorrupt > 0 || summary.bodiesStopped > 0 else {
            return nil
        }
        // A corrupt item may be a stale row the reconcile kept, which no later
        // sync pulls again, so only stopped bodies are promised a retry (#5247).
        // The notice offers feedback instead, the one thing the user can do.
        let unopened = "Some of this vault could not be opened on this \(ThisDevice.noun)."
        guard summary.metadataCorrupt == 0 else {
            return "\(unopened) Everything else is here. If it keeps happening, send feedback."
        }
        return "\(unopened) Memry will try those again next time it syncs."
    }
}
