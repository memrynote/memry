package com.memrynote.app.features.reminders

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationSettingsIntents
import com.memrynote.app.seams.ReminderAuthorization

@Composable
fun ReminderLimitNotices(
    scheduler: ReminderScheduler,
    hasReminders: Boolean,
    center: LocalNotificationCenter,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val authorization by scheduler.authorization.collectAsStateWithLifecycle()
    val exactAlarms by scheduler.exactAlarms.collectAsStateWithLifecycle()
    val beyondWindow by scheduler.beyondWindow.collectAsStateWithLifecycle()

    ReminderLimitNoticesContent(
        authorization = authorization,
        exactAlarmsAllowed = exactAlarms,
        beyondWindow = beyondWindow,
        hasReminders = hasReminders,
        onOpenNotificationSettings = { NotificationSettingsIntents.openNotificationSettings(context, center) },
        onOpenExactAlarmSettings = { NotificationSettingsIntents.openExactAlarmSettings(context) },
        modifier = modifier
    )
}

@Suppress("LongParameterList", "LongMethod")
@Composable
fun ReminderLimitNoticesContent(
    authorization: ReminderAuthorization,
    exactAlarmsAllowed: Boolean,
    beyondWindow: Int,
    hasReminders: Boolean,
    onOpenNotificationSettings: () -> Unit,
    onOpenExactAlarmSettings: () -> Unit,
    modifier: Modifier = Modifier
) {
    val showOff = authorization == ReminderAuthorization.DENIED && hasReminders
    val showInexact = authorization == ReminderAuthorization.ALLOWED && !exactAlarmsAllowed && hasReminders
    val showWindowLimit = beyondWindow > 0
    if (!showOff && !showInexact && !showWindowLimit) return

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        if (showOff) {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
                Text(
                    text = stringResource(R.string.reminders_notifications_off),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color
                )
                TextButton(
                    onClick = onOpenNotificationSettings,
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.reminders.openSettings")
                ) {
                    Text(
                        text = stringResource(R.string.reminders_open_settings),
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.tint.color
                    )
                }
            }
        }
        if (showInexact) {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
                Text(
                    text = stringResource(R.string.reminders_exact_alarms_off),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color
                )
                TextButton(
                    onClick = onOpenExactAlarmSettings,
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("reminders.exactAlarms")
                ) {
                    Text(
                        text = stringResource(R.string.reminders_exact_alarms_action),
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.tint.color
                    )
                }
            }
        }
        if (showWindowLimit) {
            Text(
                text =
                    pluralStringResource(
                        R.plurals.reminders_window_limit,
                        beyondWindow,
                        ReminderSchedulePlan.WINDOW,
                        beyondWindow
                    ),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.testTag("tasks.reminders.windowLimit")
            )
        }
    }
}
