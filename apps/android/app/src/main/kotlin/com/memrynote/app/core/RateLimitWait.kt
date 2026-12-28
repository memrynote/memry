package com.memrynote.app.core

import com.memrynote.app.R

class RateLimitWait(val seconds: ULong?) {
    fun guidance(strings: ErrorStrings): String {
        val waitSeconds = seconds
        return when {
            waitSeconds == null || waitSeconds == 0UL ->
                strings.get(R.string.error_rate_limit_unknown)

            waitSeconds < SECONDS_PER_MINUTE ->
                strings.get(R.string.error_rate_limit_moment)

            else -> formatRoundedDuration(waitSeconds, strings)
        }
    }

    private fun formatRoundedDuration(waitSeconds: ULong, strings: ErrorStrings): String {
        val minutes = (waitSeconds - 1UL) / SECONDS_PER_MINUTE + 1UL
        return if (minutes < MINUTES_PER_HOUR) {
            val count = minutes.toInt()
            strings.quantity(R.plurals.error_rate_limit_minutes, count, count)
        } else {
            val hours =
                ((waitSeconds - 1UL) / SECONDS_PER_HOUR + 1UL)
                    .coerceAtMost(Int.MAX_VALUE.toULong())
                    .toInt()
            strings.quantity(R.plurals.error_rate_limit_hours, hours, hours)
        }
    }

    companion object {
        private const val SECONDS_PER_MINUTE = 60UL
        private const val MINUTES_PER_HOUR = 60UL
        private const val SECONDS_PER_HOUR = 3600UL
    }
}
