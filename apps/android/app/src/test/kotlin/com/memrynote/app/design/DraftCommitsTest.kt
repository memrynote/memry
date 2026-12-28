package com.memrynote.app.design

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftCommitsTest {
    @Test
    fun rapidReturnBlurAndDisposeCommitsAtMostOnce() {
        val commits = DraftCommits()
        commits.begin("Original")

        val first = commits.take(draft = "Renamed", explicit = true)
        val onBlur = commits.take(draft = "Renamed", explicit = false)
        val onDispose = commits.take(draft = "Renamed", explicit = false)

        assertEquals("Renamed", first)
        assertNull(onBlur)
        assertNull(onDispose)
        assertFalse(commits.editing)
    }

    @Test
    fun untouchedOrBlankBlurDoesNotOverwriteStoredValue() {
        val commits = DraftCommits()
        commits.begin("Original")
        assertNull(commits.take(draft = "Original", explicit = false))

        commits.begin("Original")
        assertNull(commits.take(draft = "   ", explicit = false))
    }

    @Test
    fun staleReloadNeverClobbersDirtyDraftWhileCleanFieldFollowsPeer() {
        val commits = DraftCommits()
        commits.begin("Original")

        // Untouched field adopts peer update and rebases.
        assertEquals("Peer title", commits.follow(draft = "Original", stored = "Peer title"))
        assertTrue(commits.editing)

        // Dirty draft survives stale reload with older stored title.
        assertEquals("My edit", commits.follow(draft = "My edit", stored = "Peer title"))
        assertEquals("My edit", commits.take(draft = "My edit", explicit = false))
    }

    @Test
    fun failedWriteRetainsTypedTitleAcrossReloadsAndRetriesCleanly() {
        val commits = DraftCommits()
        commits.begin("Stored")

        // User commits "Typed", write fails asynchronously.
        assertEquals("Typed", commits.take(draft = "Typed", explicit = true))
        commits.onWriteFailed(attempted = "Typed", stored = "Stored")

        // Subsequent snapshot refresh with "Stored" must keep "Typed" in the field.
        assertEquals("Typed", commits.follow(draft = "Typed", stored = "Stored"))

        // Refocus (#4614) does not overwrite the re-armed base, so retrying commits "Typed".
        commits.begin("Typed")
        assertEquals("Typed", commits.take(draft = "Typed", explicit = true))
    }

    @Test
    fun failedWriteDoesNotClobberNewerEditAlreadyInFlight() {
        val commits = DraftCommits()
        commits.begin("Stored")
        assertEquals("First", commits.take(draft = "First", explicit = true))

        // User starts a newer edit before the first write's failure callback arrives.
        commits.begin("Second")
        commits.onWriteFailed(attempted = "First", stored = "Stored")

        assertEquals("Second v2", commits.take(draft = "Second v2", explicit = true))
    }
}
