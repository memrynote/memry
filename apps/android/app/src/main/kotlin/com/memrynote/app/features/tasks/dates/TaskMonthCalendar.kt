package com.memrynote.app.features.tasks.dates

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDates
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

private const val DAYS_PER_WEEK = 7
private const val FLIP_DEGREES = 180f
private val DAY_CELL_CIRCLE_SIZE = 36.dp

internal fun orderedWeekDays(weekStartsOn: Int): List<DayOfWeek> {
    val first = if (weekStartsOn == 0) DayOfWeek.SUNDAY else DayOfWeek.MONDAY
    return List(DAYS_PER_WEEK) { offset -> first.plus(offset.toLong()) }
}

internal fun monthGridCells(month: YearMonth, weekStartsOn: Int): List<LocalDate?> {
    val firstDay = month.atDay(1)
    val firstDow = if (weekStartsOn == 0) DayOfWeek.SUNDAY else DayOfWeek.MONDAY
    val leadingBlanks = (firstDay.dayOfWeek.value - firstDow.value + DAYS_PER_WEEK) % DAYS_PER_WEEK
    val daysInMonth = month.lengthOfMonth()
    val total = leadingBlanks + daysInMonth
    val rows = (total + DAYS_PER_WEEK - 1) / DAYS_PER_WEEK
    val totalCells = rows * DAYS_PER_WEEK
    return List(totalCells) { index ->
        val dayNum = index - leadingBlanks + 1
        if (dayNum in 1..daysInMonth) month.atDay(dayNum) else null
    }
}

@Suppress("LongParameterList")
@Composable
fun TaskMonthCalendar(
    selectedDate: LocalDate?,
    today: LocalDate,
    weekStartsOn: Int,
    onSelectDate: (LocalDate) -> Unit,
    modifier: Modifier = Modifier,
    showTodayButton: Boolean = true,
    tagPrefix: String = "tasks.date"
) {
    val locale = LocalLocale.current.platformLocale
    var visibleMonth by remember { mutableStateOf(YearMonth.from(selectedDate ?: today)) }
    LaunchedEffect(selectedDate) {
        if (selectedDate != null) {
            visibleMonth = YearMonth.from(selectedDate)
        }
    }
    val weekDays = remember(weekStartsOn) { orderedWeekDays(weekStartsOn) }
    val cells = remember(visibleMonth, weekStartsOn) { monthGridCells(visibleMonth, weekStartsOn) }
    val monthTitle =
        remember(visibleMonth, locale) {
            DateTimeFormatter.ofPattern("MMMM yyyy", locale).format(visibleMonth.atDay(1))
        }

    Column(
        modifier = modifier.fillMaxWidth().testTag("$tagPrefix.calendar"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        MonthHeaderRow(
            monthTitle = monthTitle,
            onPrevMonth = { visibleMonth = visibleMonth.minusMonths(1) },
            onNextMonth = { visibleMonth = visibleMonth.plusMonths(1) }
        )
        WeekdayHeaderRow(weekDays = weekDays, locale = locale, tagPrefix = tagPrefix)
        MonthGrid(
            cells = cells,
            selectedDate = selectedDate,
            today = today,
            locale = locale,
            tagPrefix = tagPrefix,
            onSelectDate = onSelectDate
        )
        if (showTodayButton) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(
                    onClick = {
                        visibleMonth = YearMonth.from(today)
                        onSelectDate(today)
                    },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("$tagPrefix.calendarToday")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_tab_today),
                        style = Tokens.Typography.supporting.style.copy(fontWeight = FontWeight.Medium),
                        color = Tokens.Text.tint.color
                    )
                }
            }
        }
    }
}

@Composable
private fun MonthHeaderRow(monthTitle: String, onPrevMonth: () -> Unit, onNextMonth: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(
            onClick = onPrevMonth,
            modifier =
                Modifier.sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
        ) {
            Icon(
                imageVector = MemryIcons.chevronForward,
                contentDescription = stringResource(R.string.tasks_calendar_previous_month),
                tint = Tokens.Text.secondary.color,
                modifier = Modifier.rotate(FLIP_DEGREES)
            )
        }
        Text(
            text = monthTitle,
            style = Tokens.Typography.label.style.copy(fontWeight = FontWeight.SemiBold),
            color = Tokens.Text.primary.color,
            textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f)
        )
        IconButton(
            onClick = onNextMonth,
            modifier =
                Modifier.sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
        ) {
            Icon(
                imageVector = MemryIcons.chevronForward,
                contentDescription = stringResource(R.string.tasks_calendar_next_month),
                tint = Tokens.Text.secondary.color
            )
        }
    }
}

@Composable
private fun WeekdayHeaderRow(weekDays: List<DayOfWeek>, locale: Locale, tagPrefix: String) {
    Row(modifier = Modifier.fillMaxWidth()) {
        for ((index, dow) in weekDays.withIndex()) {
            val shortLabel = dow.getDisplayName(TextStyle.SHORT_STANDALONE, locale)
            val fullLabel = dow.getDisplayName(TextStyle.FULL_STANDALONE, locale)
            Text(
                text = shortLabel,
                style = Tokens.Typography.caption.style.copy(fontWeight = FontWeight.Medium),
                color = Tokens.Text.tertiary.color,
                textAlign = TextAlign.Center,
                maxLines = 1,
                modifier =
                    Modifier
                        .weight(1f)
                        .semantics { contentDescription = fullLabel }
                        .testTag("$tagPrefix.calendar.weekday.$index")
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun MonthGrid(
    cells: List<LocalDate?>,
    selectedDate: LocalDate?,
    today: LocalDate,
    locale: Locale,
    tagPrefix: String,
    onSelectDate: (LocalDate) -> Unit
) {
    val rowCount = cells.size / DAYS_PER_WEEK
    for (row in 0 until rowCount) {
        Row(modifier = Modifier.fillMaxWidth()) {
            for (col in 0 until DAYS_PER_WEEK) {
                val cell = cells[row * DAYS_PER_WEEK + col]
                if (cell == null) {
                    Box(modifier = Modifier.weight(1f).heightIn(min = Tokens.Size.minimumHitArea))
                } else {
                    DayCell(
                        date = cell,
                        isSelected = cell == selectedDate,
                        isToday = cell == today,
                        locale = locale,
                        tagPrefix = tagPrefix,
                        onClick = { onSelectDate(cell) },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun DayCell(
    date: LocalDate,
    isSelected: Boolean,
    isToday: Boolean,
    locale: Locale,
    tagPrefix: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val dayKey = TaskDates.key(date)
    val fullDate = TaskDates.longDateText(dayKey, locale)
    val selectedFill = Tokens.Text.tint.color
    val selectedText = Tokens.Canvas.background.color
    val circleModifier =
        when {
            isSelected -> Modifier.size(DAY_CELL_CIRCLE_SIZE).clip(CircleShape).background(selectedFill)

            isToday ->
                Modifier
                    .size(DAY_CELL_CIRCLE_SIZE)
                    .clip(CircleShape)
                    .border(Tokens.Size.hairline, Tokens.Line.focus.color, CircleShape)

            else -> Modifier.size(DAY_CELL_CIRCLE_SIZE)
        }

    Box(
        modifier =
            modifier
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick)
                .semantics {
                    contentDescription = fullDate
                    selected = isSelected
                }
                .testTag("$tagPrefix.calendar.day.$dayKey"),
        contentAlignment = Alignment.Center
    ) {
        Box(modifier = circleModifier, contentAlignment = Alignment.Center) {
            Text(
                text = date.dayOfMonth.toString(),
                style =
                    Tokens.Typography.supporting.style.copy(
                        fontFeatureSettings = "tnum",
                        fontWeight = if (isSelected || isToday) FontWeight.SemiBold else FontWeight.Normal
                    ),
                color = if (isSelected) selectedText else Tokens.Text.primary.color
            )
        }
    }
}
