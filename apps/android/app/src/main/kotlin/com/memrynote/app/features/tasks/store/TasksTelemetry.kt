package com.memrynote.app.features.tasks.store

import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryDimensionKey
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.core.TaskChange
import com.memrynote.core.TaskPrior

private const val MAX_CHANGED_FIELDS_LENGTH = 64

class TasksTelemetry(private val telemetry: Telemetry) {
    fun projectCreated() {
        telemetry.track(
            name = TelemetryEventName.PROJECT_CREATED,
            surface = TelemetrySurface.TASKS,
            action = "created",
            objectType = "project",
            result = TelemetryResult.SUCCESS
        )
    }

    fun projectUpdated(fields: Set<String>) {
        telemetry.track(
            name = TelemetryEventName.PROJECT_UPDATED,
            surface = TelemetrySurface.TASKS,
            action = "updated",
            objectType = "project",
            result = TelemetryResult.SUCCESS,
            dimension = TelemetryDimensionKey.CHANGED_FIELDS to changedFields(fields)
        )
    }

    fun projectArchived() {
        telemetry.track(
            name = TelemetryEventName.PROJECT_ARCHIVED,
            surface = TelemetrySurface.TASKS,
            action = "archived",
            objectType = "project",
            result = TelemetryResult.SUCCESS,
            dimension = TelemetryDimensionKey.CHANGED_FIELDS to "archivedAt"
        )
    }

    fun projectDeleted() {
        telemetry.track(
            name = TelemetryEventName.PROJECT_DELETED,
            surface = TelemetrySurface.TASKS,
            action = "deleted",
            objectType = "project",
            result = TelemetryResult.SUCCESS
        )
    }

    fun projectOpened() {
        telemetry.track(
            name = TelemetryEventName.PROJECT_OPENED,
            surface = TelemetrySurface.PROJECTS,
            action = "opened"
        )
    }

    fun record(change: TaskChange) {
        repeat(change.created.size) {
            telemetry.track(
                name = TelemetryEventName.TASK_CREATED,
                surface = TelemetrySurface.TASKS,
                action = "created",
                objectType = "task",
                result = TelemetryResult.SUCCESS
            )
        }
        for (prior in change.changed) {
            trackPriorChange(prior)
        }
        repeat(change.deleted.size) {
            telemetry.track(
                name = TelemetryEventName.TASK_DELETED,
                surface = TelemetrySurface.TASKS,
                action = "deleted",
                objectType = "task",
                result = TelemetryResult.SUCCESS
            )
        }
    }

    fun reminderCreated(preset: String?) {
        if (preset == null) {
            telemetry.track(
                name = TelemetryEventName.REMINDER_CREATED,
                surface = TelemetrySurface.TASKS,
                action = "created",
                objectType = "reminder",
                source = "custom",
                result = TelemetryResult.SUCCESS
            )
        } else {
            telemetry.track(
                name = TelemetryEventName.REMINDER_CREATED,
                surface = TelemetrySurface.TASKS,
                action = "created",
                objectType = "reminder",
                source = "preset",
                dimension = TelemetryDimensionKey.VALUE to preset,
                result = TelemetryResult.SUCCESS
            )
        }
    }

    fun reminderDeleted() {
        telemetry.track(
            name = TelemetryEventName.REMINDER_DELETED,
            surface = TelemetrySurface.TASKS,
            action = "deleted",
            objectType = "reminder",
            result = TelemetryResult.SUCCESS
        )
    }

    private fun trackPriorChange(prior: TaskPrior) {
        val fields = prior.fields.map { it.field }.filterTo(HashSet()) { it in EDITABLE_FIELDS }
        if (fields.isEmpty()) return
        val completedPrior = prior.fields.firstOrNull { it.field == "completedAt" }
        if (completedPrior != null && completedPrior.json == "null") {
            telemetry.track(
                name = TelemetryEventName.TASK_COMPLETED,
                surface = TelemetrySurface.TASKS,
                action = "completed",
                objectType = "task",
                result = TelemetryResult.SUCCESS
            )
            return
        }
        if ("completedAt" in fields) {
            telemetry.track(
                name = TelemetryEventName.TASK_REOPENED,
                surface = TelemetrySurface.TASKS,
                action = "reopened",
                objectType = "task",
                result = TelemetryResult.SUCCESS
            )
        }
        telemetry.track(
            name = TelemetryEventName.TASK_UPDATED,
            surface = TelemetrySurface.TASKS,
            action = "updated",
            objectType = "task",
            result = TelemetryResult.SUCCESS,
            dimension = TelemetryDimensionKey.CHANGED_FIELDS to changedFields(fields)
        )
    }

    companion object {
        val EDITABLE_FIELDS: Set<String> =
            setOf(
                "title",
                "description",
                "projectId",
                "statusId",
                "parentId",
                "priority",
                "dueDate",
                "dueTime",
                "startDate",
                "repeatConfig",
                "repeatFrom",
                "completedAt",
                "archivedAt",
                "tags",
                "linkedNoteIds",
                "linkedCanvasIds",
                "fields"
            )

        fun changedFields(fields: Set<String>): String =
            fields.sorted().joinToString(separator = "_").take(MAX_CHANGED_FIELDS_LENGTH)
    }
}
