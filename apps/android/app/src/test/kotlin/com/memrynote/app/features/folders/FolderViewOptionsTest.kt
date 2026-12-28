package com.memrynote.app.features.folders

import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.features.notes.BrowseSort
import com.memrynote.core.NoteSummary
import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Test

class FolderViewOptionsTest {
    private val zone = ZoneOffset.UTC
    private val now: Instant = ZonedDateTime.of(2026, 5, 20, 14, 0, 0, 0, zone).toInstant()

    @Test
    fun groupsIntoDateBucketsInNewestFirstOrderWithUndatedLast() {
        val notes =
            listOf(
                note("today", modifiedDaysAgo = 0),
                note("yesterday", modifiedDaysAgo = 1),
                note("week", modifiedDaysAgo = 5),
                note("month", modifiedDaysAgo = 20),
                note("older", modifiedDaysAgo = 45),
                note("undated", modifiedDaysAgo = null)
            )
        val groups =
            FolderNoteGroup.group(
                notes = notes,
                sort = BrowseSort.MODIFIED_NEWEST,
                now = now,
                zoneId = zone,
                nameComparator = NameOrder.naturalJvm
            )
        assertEquals(
            listOf(
                FolderDateBucket.TODAY,
                FolderDateBucket.YESTERDAY,
                FolderDateBucket.PREVIOUS_WEEK,
                FolderDateBucket.PREVIOUS_MONTH,
                FolderDateBucket.OLDER,
                FolderDateBucket.UNDATED
            ),
            groups.map { it.bucket }
        )
        assertEquals(listOf("today"), groups[0].notes.map { it.id })
        assertEquals(listOf("undated"), groups.last().notes.map { it.id })
    }

    @Test
    fun oldestFirstReversesDatedBucketsButKeepsUndatedLast() {
        val notes =
            listOf(
                note("today", modifiedDaysAgo = 0),
                note("older", modifiedDaysAgo = 45),
                note("undated", modifiedDaysAgo = null)
            )
        val groups =
            FolderNoteGroup.group(
                notes = notes,
                sort = BrowseSort.MODIFIED_OLDEST,
                now = now,
                zoneId = zone,
                nameComparator = NameOrder.naturalJvm
            )
        assertEquals(
            listOf(FolderDateBucket.OLDER, FolderDateBucket.TODAY, FolderDateBucket.UNDATED),
            groups.map { it.bucket }
        )
    }

    @Test
    fun createdSortBucketsByCreatedDateInsteadOfModifiedDate() {
        val noteCreatedOldModifiedToday =
            NoteSummary(
                id = "n1",
                title = "Old Creation",
                folderPath = "work",
                emoji = null,
                iconColor = null,
                createdAt = daysAgo(40),
                modifiedAt = daysAgo(0),
                aliases = emptyList()
            )
        val groups =
            FolderNoteGroup.group(
                notes = listOf(noteCreatedOldModifiedToday),
                sort = BrowseSort.CREATED_NEWEST,
                now = now,
                zoneId = zone,
                nameComparator = NameOrder.naturalJvm
            )
        assertEquals(listOf(FolderDateBucket.OLDER), groups.map { it.bucket })
    }

    @Test
    fun futureTimestampClampsToToday() {
        val futureNote =
            NoteSummary(
                id = "future",
                title = "Clock Skew",
                folderPath = null,
                emoji = null,
                iconColor = null,
                createdAt = now.plusSeconds(86_400 * 3).toEpochMilli(),
                modifiedAt = now.plusSeconds(86_400 * 3).toEpochMilli(),
                aliases = emptyList()
            )
        val groups =
            FolderNoteGroup.group(
                notes = listOf(futureNote),
                sort = BrowseSort.MODIFIED_NEWEST,
                now = now,
                zoneId = zone,
                nameComparator = NameOrder.naturalJvm
            )
        assertEquals(listOf(FolderDateBucket.TODAY), groups.map { it.bucket })
    }

    @Test
    fun groupingFromRawFallsBackToNoneOnUnknownValue() {
        assertEquals(FolderNoteGrouping.NONE, FolderNoteGrouping.fromRaw(null))
        assertEquals(FolderNoteGrouping.NONE, FolderNoteGrouping.fromRaw("tag"))
        assertEquals(FolderNoteGrouping.DATE, FolderNoteGrouping.fromRaw("date"))
    }

    private fun note(id: String, modifiedDaysAgo: Long?): NoteSummary = NoteSummary(
        id = id,
        title = id,
        folderPath = "work",
        emoji = null,
        iconColor = null,
        createdAt = modifiedDaysAgo?.let(::daysAgo),
        modifiedAt = modifiedDaysAgo?.let(::daysAgo),
        aliases = emptyList()
    )

    private fun daysAgo(days: Long): Long = now.minusSeconds(days * 86_400L).toEpochMilli()
}
