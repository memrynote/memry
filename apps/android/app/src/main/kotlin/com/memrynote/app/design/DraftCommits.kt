package com.memrynote.app.design

import androidx.compose.runtime.saveable.Saver

/**
 * Single draft-commit owner for a text field editing a stored value.
 *
 * Tracks the value the field showed when focus arrived ([base]). Only a draft
 * that differs from [base] commits, so an untouched field or a draft reverted
 * back to [base] never overwrites a concurrent peer edit. The first [take] ends
 * the edit so Return + blur + dispose write at most once.
 *
 * On a failed write, [onWriteFailed] preserves any typed draft and re-arms the
 * base to [stored] when the user has not already started a newer edit, so stale
 * reloads cannot replace the draft and retrying or editing again commits cleanly
 * (#4614).
 */
class DraftCommits(initialBase: String? = null) {
    private var base: String? = initialBase

    val editing: Boolean
        get() = base != null

    fun begin(draft: String) {
        if (base == null) {
            base = draft
        }
    }

    fun rebase(draft: String) {
        if (base != null) {
            base = draft
        }
    }

    fun take(draft: String, explicit: Boolean): String? {
        val currentBase = base
        base = null
        return when {
            currentBase == null -> null
            draft == currentBase -> null
            !explicit && draft.isBlank() -> null
            else -> draft
        }
    }

    fun follow(draft: String, stored: String): String {
        val currentBase = base
        return when {
            currentBase == null -> stored

            draft == stored -> {
                base = stored
                stored
            }

            draft != currentBase -> draft

            else -> {
                base = stored
                stored
            }
        }
    }

    /**
     * Re-arms the edit base after a core write failed so the user's typed
     * [attempted] draft stays intact across reloads and can be retried or
     * refined without losing changes.
     */
    fun onWriteFailed(attempted: String, stored: String) {
        if (base == null || base == attempted) {
            base = stored
        }
    }

    companion object {
        val Saver: Saver<DraftCommits, Any> =
            Saver(
                save = { commits -> commits.base ?: false },
                restore = { saved -> DraftCommits(initialBase = saved as? String) }
            )
    }
}
