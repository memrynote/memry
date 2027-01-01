package com.memrynote.app.editor.metadata

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.memrynote.app.design.DraftCommits

class MetadataDraft(initial: String) {
    val field = TextFieldState(initial)
    private val commits = DraftCommits()
    private var pending = 0
    private var failed: String? = null
    var focused = false
        private set

    val text: String get() = this.field.text.toString()

    fun focus() {
        focused = true
        failed = null
        commits.begin(text)
    }

    fun follow(stored: String) {
        if (pending != 0 || failed != null || field.composition != null) return
        if (commits.follow(text, stored) != text) {
            field.setTextAndPlaceCursorAtEnd(stored)
        }
    }

    fun take(keepFocus: Boolean): String? {
        focused = focused && keepFocus
        if (failed == text || (keepFocus && field.composition != null)) return null
        val change = commits.take(text, explicit = true)
        if (focused) commits.begin(text)
        if (change != null) pending++
        return change
    }

    fun landed(attempt: String, success: Boolean, stored: String) {
        pending--
        if (pending != 0) return
        if (!success) {
            failed = attempt
            commits.onWriteFailed(attempt, stored)
        } else {
            failed = null
            follow(stored)
        }
    }
}
