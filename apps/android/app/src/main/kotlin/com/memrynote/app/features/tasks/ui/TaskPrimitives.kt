package com.memrynote.app.features.tasks.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.AdaptiveColor
import com.memrynote.app.design.Chip
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDueLabel
import com.memrynote.app.features.tasks.store.TaskListRules

private val STATUS_ICON_DEFAULT_SIZE = 22.dp
private val PRIORITY_BAR_WIDTH = 16.dp
private val PRIORITY_BAR_HEIGHT = 14.dp
private val PROGRESS_RING_SIZE = 14.dp
private val PROJECT_DOT_SIZE = 8.dp
private const val PRIORITY_BAR_COUNT = 4
private const val STATUS_STROKE_RATIO = 0.10f
private const val DASH_LENGTH_RATIO = 0.16f
private const val DASH_GAP_RATIO = 0.14f
private const val HALF_SWEEP_DEGREES = 180f
private const val FULL_SWEEP_DEGREES = 360f
private const val RING_START_ANGLE = -90f
private const val PROGRESS_RING_STROKE_RATIO = 7f

fun dueToneAdaptiveColor(tone: TaskDueLabel.Tone): AdaptiveColor = when (tone) {
    TaskDueLabel.Tone.OVERDUE -> Tokens.Task.dueOverdue
    TaskDueLabel.Tone.TODAY -> Tokens.Task.dueToday
    TaskDueLabel.Tone.TOMORROW -> Tokens.Task.dueTomorrow
    TaskDueLabel.Tone.UPCOMING -> Tokens.Task.dueUpcoming
    TaskDueLabel.Tone.LATER, TaskDueLabel.Tone.DONE -> Tokens.Text.tertiary
}

fun dueToneChipColor(tone: TaskDueLabel.Tone): AdaptiveColor = when (tone) {
    TaskDueLabel.Tone.OVERDUE -> Tokens.Task.dueOverdue
    TaskDueLabel.Tone.TODAY -> Tokens.Task.dueToday
    TaskDueLabel.Tone.TOMORROW -> Tokens.Task.dueTomorrow
    TaskDueLabel.Tone.UPCOMING -> Tokens.Task.dueUpcoming
    TaskDueLabel.Tone.LATER, TaskDueLabel.Tone.DONE -> Tokens.Text.secondary
}

@Composable
fun TaskStatusIcon(
    statusType: String?,
    isDone: Boolean,
    modifier: Modifier = Modifier,
    color: Color? = null,
    size: Dp = STATUS_ICON_DEFAULT_SIZE
) {
    val description =
        if (isDone) {
            TaskListRules.statusTypeLabel("done").resolve()
        } else {
            TaskListRules.statusTypeLabel(statusType).resolve()
        }
    if (isDone) {
        Icon(
            imageVector = MemryIcons.checkCircle,
            contentDescription = description,
            tint = Tokens.Task.complete.color,
            modifier = modifier.size(size)
        )
        return
    }
    val tint =
        if (statusType == "in_progress") {
            color ?: Tokens.Task.dueToday.color
        } else {
            Tokens.Text.tertiary.color
        }
    Canvas(
        modifier = modifier.size(size).semantics { contentDescription = description }
    ) {
        val strokeWidth = (this.size.minDimension * STATUS_STROKE_RATIO).coerceAtLeast(1.5.dp.toPx())
        val radius = (this.size.minDimension - strokeWidth) / 2f
        val topLeft = Offset(strokeWidth / 2f, strokeWidth / 2f)
        val arcSize = Size(radius * 2f, radius * 2f)
        if (statusType == "in_progress") {
            drawCircle(color = tint, radius = radius, style = Stroke(width = strokeWidth))
            drawArc(
                color = tint,
                startAngle = 90f,
                sweepAngle = HALF_SWEEP_DEGREES,
                useCenter = true,
                topLeft = topLeft,
                size = arcSize
            )
        } else {
            val dash = this.size.minDimension * DASH_LENGTH_RATIO
            val gap = this.size.minDimension * DASH_GAP_RATIO
            drawCircle(
                color = tint,
                radius = radius,
                style =
                    Stroke(
                        width = strokeWidth,
                        cap = StrokeCap.Round,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, gap), 0f)
                    )
            )
        }
    }
}

@Composable
fun TaskPriorityIcon(priority: Long, modifier: Modifier = Modifier, showEmpty: Boolean = false) {
    if (priority <= 0L && !showEmpty) return
    val activeCount = priority.toInt().coerceIn(0, PRIORITY_BAR_COUNT)
    val activeColor = if (activeCount > 0) Tokens.Task.priority(priority).color else Tokens.Text.tertiary.color
    val inactiveColor = Tokens.Line.border.color
    val label = stringResource(R.string.tasks_row_priority, TaskListRules.priorityLabel(priority).resolve())
    Canvas(
        modifier =
            modifier
                .size(width = PRIORITY_BAR_WIDTH, height = PRIORITY_BAR_HEIGHT)
                .semantics { contentDescription = label }
    ) {
        val gap = 2.dp.toPx()
        val barWidth = ((size.width - gap * (PRIORITY_BAR_COUNT - 1)) / PRIORITY_BAR_COUNT).coerceAtLeast(1f)
        val corner = CornerRadius(barWidth / 2f, barWidth / 2f)
        for (i in 0 until PRIORITY_BAR_COUNT) {
            val heightFraction = (i + 1).toFloat() / PRIORITY_BAR_COUNT.toFloat()
            val barHeight = (size.height * (0.30f + 0.70f * heightFraction)).coerceAtLeast(barWidth)
            val x = i * (barWidth + gap)
            val y = size.height - barHeight
            drawRoundRect(
                color = if (i < activeCount) activeColor else inactiveColor,
                topLeft = Offset(x, y),
                size = Size(barWidth, barHeight),
                cornerRadius = corner
            )
        }
    }
}

@Composable
fun TaskProgressRing(fraction: Float, color: Color, modifier: Modifier = Modifier, size: Dp = PROGRESS_RING_SIZE) {
    val trackColor = Tokens.Line.border.color
    val clamped = fraction.coerceIn(0f, 1f)
    Canvas(modifier = modifier.size(size).clearAndSetSemantics {}) {
        val strokeWidth = (this.size.minDimension / PROGRESS_RING_STROKE_RATIO).coerceAtLeast(1.dp.toPx())
        val inset = strokeWidth / 2f
        val arcSize = Size(this.size.width - strokeWidth, this.size.height - strokeWidth)
        drawCircle(
            color = trackColor,
            radius = arcSize.minDimension / 2f,
            style = Stroke(width = strokeWidth)
        )
        if (clamped > 0f) {
            drawArc(
                color = color,
                startAngle = RING_START_ANGLE,
                sweepAngle = FULL_SWEEP_DEGREES * clamped,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = arcSize,
                style = Stroke(width = strokeWidth, cap = StrokeCap.Round)
            )
        }
    }
}

@Composable
fun TaskProjectDot(color: String?, modifier: Modifier = Modifier, size: Dp = PROJECT_DOT_SIZE) {
    val dotColor = Tokens.Palette.color(color)
    Canvas(modifier = modifier.size(size).clearAndSetSemantics {}) {
        drawCircle(color = dotColor)
    }
}

@Composable
fun TaskProjectChip(name: String, color: String?, modifier: Modifier = Modifier) {
    val description = stringResource(R.string.tasks_row_project, name)
    Row(
        modifier = modifier.clearAndSetSemantics { contentDescription = description },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
        verticalAlignment = Alignment.CenterVertically
    ) {
        TaskProjectDot(color = color)
        Text(
            text = name,
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.tertiary.color,
            maxLines = 1
        )
    }
}

@Composable
fun TaskSubtaskProgress(done: Int, total: Int, modifier: Modifier = Modifier) {
    if (total <= 0) return
    val description = stringResource(R.string.tasks_row_subtasks, done, total)
    val ringColor = if (done == total) Tokens.Task.complete.color else Tokens.Text.secondary.color
    Row(
        modifier = modifier.clearAndSetSemantics { contentDescription = description },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
        verticalAlignment = Alignment.CenterVertically
    ) {
        TaskProgressRing(fraction = done.toFloat() / total.toFloat(), color = ringColor)
        Text(
            text = "$done/$total",
            style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
            color = Tokens.Text.tertiary.color
        )
    }
}

@Composable
fun TaskDueBadge(label: TaskDueLabel, modifier: Modifier = Modifier) {
    val dayStr = label.day.resolve()
    val text = if (label.time != null) "$dayStr ${label.time}" else dayStr
    val a11y =
        if (label.tone == TaskDueLabel.Tone.OVERDUE) {
            stringResource(R.string.tasks_row_overdue_due, text)
        } else {
            stringResource(R.string.tasks_row_due, text)
        }
    Text(
        text = text,
        style = Tokens.Typography.caption.style,
        color = dueToneAdaptiveColor(label.tone).color,
        modifier = modifier.semantics { contentDescription = a11y }
    )
}

@Composable
fun TaskTagChip(tag: String, modifier: Modifier = Modifier, color: String? = null) {
    val label = stringResource(R.string.tasks_row_tag_label, tag)
    Chip(
        text = tag,
        color = Tokens.Palette.color(value = color, tag = tag),
        symbol = "#",
        modifier = modifier.semantics { contentDescription = label }
    )
}
