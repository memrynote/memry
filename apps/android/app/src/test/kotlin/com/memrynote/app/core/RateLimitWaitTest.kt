package com.memrynote.app.core

import com.memrynote.app.R
import org.junit.Assert.assertEquals
import org.junit.Test

class RateLimitWaitTest {
    private val strings =
        object : ErrorStrings {
            override fun get(id: Int, vararg args: Any): String = when (id) {
                R.string.error_rate_limit_unknown ->
                    "Nothing has been lost. Try again in a little while."

                R.string.error_rate_limit_moment ->
                    "Nothing has been lost. Try again in a moment."

                else -> error("unexpected string id $id")
            }

            override fun quantity(id: Int, quantity: Int, vararg args: Any): String = when (id) {
                R.plurals.error_rate_limit_minutes ->
                    if (quantity == 1) {
                        "Nothing has been lost. Try again in about 1 minute."
                    } else {
                        "Nothing has been lost. Try again in about ${args[0]} minutes."
                    }

                R.plurals.error_rate_limit_hours ->
                    if (quantity == 1) {
                        "Nothing has been lost. Try again in about 1 hour."
                    } else {
                        "Nothing has been lost. Try again in about ${args[0]} hours."
                    }

                else -> error("unexpected plural id $id")
            }
        }

    @Test
    fun formatsRateLimitWaitThresholds() {
        val cases =
            listOf(
                null to "Nothing has been lost. Try again in a little while.",
                0UL to "Nothing has been lost. Try again in a little while.",
                43UL to "Nothing has been lost. Try again in a moment.",
                60UL to "Nothing has been lost. Try again in about 1 minute.",
                61UL to "Nothing has been lost. Try again in about 2 minutes.",
                2358UL to "Nothing has been lost. Try again in about 40 minutes.",
                3600UL to "Nothing has been lost. Try again in about 1 hour.",
                3601UL to "Nothing has been lost. Try again in about 2 hours."
            )

        for ((seconds, expected) in cases) {
            assertEquals("seconds=$seconds", expected, RateLimitWait(seconds).guidance(strings))
        }
    }
}
