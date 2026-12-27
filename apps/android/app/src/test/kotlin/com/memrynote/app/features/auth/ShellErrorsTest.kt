package com.memrynote.app.features.auth

import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.seams.GoogleSignInFailureKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ShellErrorsTest {
    private val errors =
        ShellErrors(
            ErrorStrings { id, args ->
                if (args.isEmpty()) "res:$id" else "res:$id(${args.joinToString(",")})"
            }
        )

    private data class Row(
        val actual: UserFacingError,
        val code: String,
        val recourse: UserFacingError.Recourse,
        val visible: Boolean,
        val hasGuidance: Boolean = true
    )

    @Test
    fun mapsCodeRecourseAndVisibilityForEveryShellError() {
        val rows = environmentAndSignInRows() + googleRows()
        for (row in rows) {
            assertEquals(ErrorCode(row.code), row.actual.code)
            assertEquals("recourse for ${row.code}", row.recourse, row.actual.recourse)
            assertEquals("visibility for ${row.code}", row.visible, row.actual.isUserVisible)
            if (row.hasGuidance) {
                assertNotNull("guidance for ${row.code}", row.actual.guidance)
            } else {
                assertNull("guidance for ${row.code}", row.actual.guidance)
            }
        }
    }

    private fun environmentAndSignInRows(): List<Row> = listOf(
        Row(
            errors.syncEnvironmentFault(SyncEnvironmentFault.UNRECOGNISED_NAME),
            "shell.syncEnvironmentUnrecognised",
            UserFacingError.Recourse.BLOCKED,
            visible = true
        ),
        Row(
            errors.syncEnvironmentFault(SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE),
            "shell.syncEnvironmentProductionRefused",
            UserFacingError.Recourse.BLOCKED,
            visible = true
        ),
        Row(
            errors.syncEnvironmentFault(SyncEnvironmentFault.NOT_CONFIGURED),
            "shell.syncEnvironmentMissing",
            UserFacingError.Recourse.BLOCKED,
            visible = true
        ),
        Row(
            errors.codeNotSixDigits,
            "signIn.codeNotSixDigits",
            UserFacingError.Recourse.RETRY,
            visible = true
        ),
        Row(
            errors.codeRequestsSpent,
            "signIn.codeRequestsSpent",
            UserFacingError.Recourse.RETRY_LATER,
            visible = true
        )
    )

    private fun googleRows(): List<Row> = listOf(
        Row(
            errors.googleSignInCancelled,
            "googleSignIn.cancelled",
            UserFacingError.Recourse.RETRY,
            visible = false,
            hasGuidance = false
        ),
        Row(
            errors.googleSignInFailure(GoogleSignInFailureKind.NOT_CONFIGURED),
            "googleSignIn.notConfigured",
            UserFacingError.Recourse.BLOCKED,
            visible = true
        ),
        Row(
            errors.googleSignInFailure(GoogleSignInFailureKind.NO_ACCOUNT),
            "googleSignIn.noAccount",
            UserFacingError.Recourse.BLOCKED,
            visible = true
        ),
        Row(
            errors.googleSignInFailure(GoogleSignInFailureKind.UNAVAILABLE),
            "googleSignIn.unavailable",
            UserFacingError.Recourse.BLOCKED,
            visible = true
        ),
        Row(
            errors.googleSignInFailure(GoogleSignInFailureKind.PROVIDER_REFUSED),
            "googleSignIn.providerRefused",
            UserFacingError.Recourse.RETRY,
            visible = true
        ),
        Row(
            errors.googleSignInFailure(GoogleSignInFailureKind.TOKEN_UNREADABLE),
            "googleSignIn.tokenUnreadable",
            UserFacingError.Recourse.RETRY,
            visible = true
        )
    )
}
