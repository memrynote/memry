package com.memrynote.app.core

import com.memrynote.app.R
import com.memrynote.core.ApiException
import com.memrynote.core.LinkingException

// Exhaustive 14-variant sealed dispatch; splitting or adding an else violates the contract.
@Suppress("CyclomaticComplexMethod", "LongMethod")
internal fun ErrorMapping.mapLinkingError(error: LinkingException): UserFacingError = when (error) {
    is LinkingException.InvalidQrPayload ->
        copy(
            ErrorCode("linking.invalidQrPayload"),
            strings.get(R.string.error_linking_invalid_qr_payload_title),
            strings.get(R.string.error_linking_invalid_qr_payload_guidance),
            UserFacingError.Recourse.RETRY
        )

    is LinkingException.InvalidLength ->
        copy(
            ErrorCode("linking.invalidLength"),
            strings.get(R.string.error_linking_invalid_length_title),
            strings.get(R.string.error_linking_invalid_length_guidance),
            UserFacingError.Recourse.RETRY
        )

    is LinkingException.InvalidBase64 ->
        copy(
            ErrorCode("linking.invalidBase64"),
            strings.get(R.string.error_linking_invalid_base64_title),
            strings.get(R.string.error_linking_invalid_base64_guidance),
            UserFacingError.Recourse.RETRY
        )

    is LinkingException.ScanMacInvalid ->
        copy(
            ErrorCode("linking.scanMacInvalid"),
            strings.get(R.string.error_linking_scan_mac_invalid_title),
            strings.get(R.string.error_linking_scan_mac_invalid_guidance),
            UserFacingError.Recourse.RETRY
        )

    is LinkingException.ConfirmMacInvalid ->
        copy(
            ErrorCode("linking.confirmMacInvalid"),
            strings.get(R.string.error_linking_confirm_mac_invalid_title),
            strings.get(R.string.error_linking_confirm_mac_invalid_guidance)
        )

    is LinkingException.InvalidVaultTransfer ->
        copy(
            ErrorCode("linking.invalidVaultTransfer"),
            strings.get(R.string.error_linking_invalid_vault_transfer_title),
            strings.get(R.string.error_linking_invalid_vault_transfer_guidance, device.noun)
        )

    is LinkingException.SessionExpired ->
        copy(
            ErrorCode("linking.sessionExpired"),
            strings.get(R.string.error_linking_session_expired_title),
            strings.get(R.string.error_linking_session_expired_guidance),
            UserFacingError.Recourse.RETRY
        )

    is LinkingException.NotScanned ->
        copy(
            ErrorCode("linking.notScanned"),
            strings.get(R.string.error_linking_not_scanned_title),
            strings.get(R.string.error_linking_not_scanned_guidance),
            UserFacingError.Recourse.RETRY
        )

    is LinkingException.AlreadyScanned ->
        copy(
            ErrorCode("linking.alreadyScanned"),
            strings.get(R.string.error_linking_already_scanned_title),
            strings.get(R.string.error_linking_already_scanned_guidance)
        )

    is LinkingException.PollBudgetExhausted ->
        copy(
            ErrorCode("linking.pollBudgetExhausted"),
            strings.get(R.string.error_linking_poll_budget_exhausted_title),
            strings.get(R.string.error_linking_poll_budget_exhausted_guidance),
            UserFacingError.Recourse.RETRY_LATER
        )

    is LinkingException.Crypto -> userFacing(error.source)

    is LinkingException.Cbor -> userFacing(error.source)

    is LinkingException.Api -> linkingRefusal(error.source) ?: userFacing(error.source)

    is LinkingException.SecureStore -> userFacing(error.source)
}

private fun ErrorMapping.linkingRefusal(error: ApiException): UserFacingError? {
    val status = error as? ApiException.Status ?: return null
    return when (status.code) {
        "LINKING_ACCOUNT_MISMATCH" ->
            copy(
                ErrorCode("linking.accountMismatch"),
                strings.get(R.string.error_linking_account_mismatch_title, device.noun),
                strings.get(R.string.error_linking_account_mismatch_guidance)
            )

        "LINKING_SESSION_EXPIRED" -> userFacing(LinkingException.SessionExpired())

        "LINKING_SECRET_INVALID" -> userFacing(LinkingException.ScanMacInvalid())

        "LINKING_CONCURRENT_ATTEMPT" ->
            copy(
                ErrorCode("linking.codeTaken"),
                strings.get(R.string.error_linking_code_taken_title),
                strings.get(R.string.error_linking_code_taken_guidance),
                UserFacingError.Recourse.RETRY
            )

        "LINKING_SESSION_NOT_FOUND",
        "LINKING_INVALID_TRANSITION" ->
            copy(
                ErrorCode("linking.codeInactive"),
                strings.get(R.string.error_linking_code_inactive_title),
                strings.get(R.string.error_linking_code_inactive_guidance),
                UserFacingError.Recourse.RETRY
            )

        else -> null
    }
}
