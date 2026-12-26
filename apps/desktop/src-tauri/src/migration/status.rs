//! What the migration view shows: one [`MigrationStatus`], in the user's language, built from a
//! progress update, a failure or the end of the run. `preboot.js` writes its strings into
//! `textContent` and does no lookup of its own.

use memry_desktop::electron_import::progress::{Phase, ProgressUpdate};
use memry_desktop::i18n::{self, Arg, Args};
use serde::{Deserialize, Serialize};

use super::MigrationFailure;

/// `idle` on a launch that migrates nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MigrationState {
    Idle,
    Running,
    Failed,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MigrationStatus {
    /// Grows with every change, so the page drops an answer older than an update it was sent.
    pub seq: u32,
    pub state: MigrationState,
    /// 0 to 100.
    pub percent: u8,
    pub title: String,
    /// The phase line while running.
    pub phase: Option<String>,
    pub body: String,
    pub note: Option<String>,
    /// The failing check, as Step 37e2's `RunError::check` names it.
    pub check: Option<String>,
    /// The line that names `check` to the user.
    pub check_line: Option<String>,
    /// The error message, in English like the log.
    pub details: Option<String>,
    /// The failure offers Sign in again (Secrets rule 1): an Electron secret could not be read.
    pub sign_in_again: bool,
}

impl MigrationStatus {
    fn new(state: MigrationState, percent: u8, title: String, body: String) -> Self {
        Self {
            seq: 0,
            state,
            percent,
            title,
            phase: None,
            body,
            note: None,
            check: None,
            check_line: None,
            details: None,
            sign_in_again: false,
        }
    }
}

fn text(locale: &str, key: &str) -> String {
    i18n::t(locale, key, &Args::new())
}

fn count(value: u32) -> Arg {
    Arg::from(i64::from(value))
}

pub fn idle() -> MigrationStatus {
    MigrationStatus::new(MigrationState::Idle, 0, String::new(), String::new())
}

pub fn running(locale: &str, update: &ProgressUpdate) -> MigrationStatus {
    let phase = match update.phase {
        Phase::AppState => text(locale, "system:migration.phase.preparing"),
        Phase::Secrets => text(locale, "system:migration.phase.secrets"),
        Phase::Vault => i18n::t(
            locale,
            "system:migration.phase.vault",
            &Args::from([
                ("current".to_owned(), count(update.current)),
                ("total".to_owned(), count(update.total)),
            ]),
        ),
        Phase::Finish => text(locale, "system:migration.phase.checking"),
    };
    let mut status = MigrationStatus::new(
        MigrationState::Running,
        percent(update),
        text(locale, "system:migration.running.title"),
        text(locale, "system:migration.running.note"),
    );
    status.phase = Some(phase);
    status
}

/// The share of the run done when `update` arrives: 10% for the app state, 10% for the
/// secrets, 70% for the vaults and the rest for the checks. Never 100 before the end.
fn percent(update: &ProgressUpdate) -> u8 {
    let share = |done: u32, of: u32, span: u32| (span * done.min(of)).checked_div(of).unwrap_or(0);
    let value = match update.phase {
        Phase::AppState => share(update.current, update.total, 10),
        Phase::Secrets => 10 + share(update.current, update.total, 10),
        Phase::Vault => 20 + share(update.current.saturating_sub(1), update.total, 70),
        Phase::Finish => 90,
    };
    u8::try_from(value.min(99)).unwrap_or(99)
}

pub fn failed(locale: &str, failure: &MigrationFailure) -> MigrationStatus {
    let mut status = MigrationStatus::new(
        MigrationState::Failed,
        0,
        text(locale, "system:migration.failed.title"),
        advice(locale, failure),
    );
    status.note = Some(text(locale, "system:migration.failed.note"));
    status.check_line = Some(i18n::t(
        locale,
        "system:migration.failed.check",
        &Args::from([("check".to_owned(), Arg::from(failure.check.as_str()))]),
    ));
    status.check = Some(failure.check.clone());
    status.details = Some(failure.details.clone());
    status.sign_in_again = offers_sign_in_again(&failure.check);
    status
}

/// The secrets failures Sign in again gets past (`SecretsError::Unreadable` and
/// `KeytarUnlisted`): it skips the sync secrets and every unreadable entry.
fn offers_sign_in_again(check: &str) -> bool {
    matches!(check, "secrets:unreadable" | "secrets:keytar-unlisted")
}

/// How many journal day files the advice names before it counts the rest.
const LISTED_DAY_FILES: usize = 5;

/// The advice for `failure`. The journal day advice names the day files in `{file}`, or has
/// a variant without it when the refusal carries none.
fn advice(locale: &str, failure: &MigrationFailure) -> String {
    let key = failure_body(&failure.check);
    let without_files = match key {
        "system:migration.failed.unreadableJournalDay" => {
            "system:migration.failed.unreadableJournalDayAny"
        }
        "system:migration.failed.undrainedJournalDay" => {
            "system:migration.failed.undrainedJournalDayAny"
        }
        _ => return text(locale, key),
    };
    if failure.day_files.is_empty() {
        return text(locale, without_files);
    }
    let files = day_file_list(locale, &failure.day_files);
    i18n::t(
        locale,
        key,
        &Args::from([("file".to_owned(), Arg::from(files.as_str()))]),
    )
}

/// The first [`LISTED_DAY_FILES`] names, then "and N more" for the rest.
fn day_file_list(locale: &str, files: &[String]) -> String {
    let listed = files[..files.len().min(LISTED_DAY_FILES)].join(", ");
    let rest = files.len().saturating_sub(LISTED_DAY_FILES);
    if rest == 0 {
        return listed;
    }
    i18n::t(
        locale,
        "system:migration.failed.andMore",
        &Args::from([
            ("files".to_owned(), Arg::from(listed.as_str())),
            (
                "count".to_owned(),
                Arg::from(i64::try_from(rest).unwrap_or(i64::MAX)),
            ),
        ]),
    )
}

/// The advice for a failing check. The names are `RunError::check` of Step 37e2; a check of
/// the verification report or an import error gets the general advice and its own name.
fn failure_body(check: &str) -> &'static str {
    match check {
        "electron-running" => "system:migration.failed.electronRunning",
        "disk-space" => "system:migration.failed.diskSpace",
        // Both are finished by opening the vault in the previous app once.
        "electron-schema" | "unfinished-tag-rename" => "system:migration.failed.electronSchema",
        "shared-store" => "system:migration.failed.sharedStore",
        "vault-unreachable" => "system:migration.failed.vaultUnreachable",
        "io" => "system:migration.failed.io",
        "source-changed" => "system:migration.failed.sourceChanged",
        "core-file-exists" => "system:migration.failed.coreFileExists",
        "malformed-row" => "system:migration.failed.malformedRow",
        "delete-without-device" => "system:migration.failed.deleteWithoutDevice",
        "unreadable-journal-day" => "system:migration.failed.unreadableJournalDay",
        "undrained-journal-day" => "system:migration.failed.undrainedJournalDay",
        "secrets:device_key_mismatch" => "system:migration.failed.deviceKeyMismatch",
        "secrets:KeyVerifierMismatch" => "system:migration.failed.keyVerifierMismatch",
        // A sign-in this app made before the import (the boot pause blocks one during it).
        "secrets:target-occupied" => "system:migration.failed.targetOccupied",
        check if offers_sign_in_again(check) => "system:migration.failed.secretsSignInAgain",
        check if check.starts_with("secrets:") => "system:migration.failed.secrets",
        _ => "system:migration.failed.verification",
    }
}

pub fn done(locale: &str) -> MigrationStatus {
    MigrationStatus::new(
        MigrationState::Done,
        100,
        text(locale, "system:migration.done.title"),
        text(locale, "system:migration.done.body"),
    )
}

/// The page's fixed copy: the button labels and the line for a missing report.
pub fn page_slots(locale: &str) -> Vec<(&'static str, String)> {
    vec![
        ("retry", text(locale, "system:migration.retry")),
        (
            "sign-in-again",
            text(locale, "system:migration.signInAgain"),
        ),
        ("show-details", text(locale, "system:migration.showDetails")),
        (
            "report-missing",
            text(locale, "system:migration.reportMissing"),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use memry_desktop::electron_import::ImportError;
    use memry_desktop::electron_import::orchestrator::RunError;

    use super::*;

    fn update(phase: Phase, current: u32, total: u32) -> ProgressUpdate {
        ProgressUpdate {
            phase,
            current,
            total,
            label: String::new(),
        }
    }

    #[test]
    fn the_bar_moves_forward_through_the_phases_and_stays_below_100_until_done() {
        let steps = [
            update(Phase::AppState, 0, 4),
            update(Phase::AppState, 4, 4),
            update(Phase::Secrets, 1, 1),
            update(Phase::Vault, 1, 3),
            update(Phase::Vault, 2, 3),
            update(Phase::Vault, 3, 3),
            update(Phase::Finish, 0, 0),
        ];
        let values: Vec<u8> = steps.iter().map(percent).collect();
        assert_eq!(values, [0, 10, 20, 20, 43, 66, 90]);
        assert_eq!(percent(&update(Phase::Vault, 9, 0)), 20);
        assert_eq!(done("en").percent, 100);
    }

    #[test]
    fn the_vault_phase_line_counts_vaults() {
        let status = running("en", &update(Phase::Vault, 2, 3));
        assert_eq!(status.phase.as_deref(), Some("Moving vault 2 of 3…"));
        assert_eq!(status.state, MigrationState::Running);
    }

    #[test]
    fn a_failure_names_its_check_and_keeps_the_message_as_details() {
        let failure = MigrationFailure {
            check: "secrets:unreadable".to_owned(),
            details: "the safe storage key is missing".to_owned(),
            day_files: Vec::new(),
        };
        let status = failed("en", &failure);
        assert_eq!(status.check.as_deref(), Some("secrets:unreadable"));
        assert_eq!(
            status.check_line.as_deref(),
            Some("Failed check: secrets:unreadable")
        );
        assert_eq!(
            status.details.as_deref(),
            Some("the safe storage key is missing")
        );
        assert_eq!(
            status.body,
            text("en", "system:migration.failed.secretsSignInAgain"),
            "an unreadable secret gets the advice that names Sign in again"
        );
        assert!(status.sign_in_again);
    }

    /// Secrets rule 1: only an unreadable Electron secret (or an unlisted legacy keychain)
    /// offers Sign in again; every other failure offers Try again alone.
    #[test]
    fn only_an_unreadable_secret_offers_sign_in_again() {
        let offered = |check: &str| {
            let failure = MigrationFailure {
                check: check.to_owned(),
                details: String::new(),
                day_files: Vec::new(),
            };
            failed("en", &failure).sign_in_again
        };
        assert!(offered("secrets:unreadable"));
        assert!(offered("secrets:keytar-unlisted"));
        for check in [
            "secrets:read",
            "secrets:target-occupied",
            "secrets:device_key_mismatch",
            "secrets:KeyVerifierMismatch",
            "disk-space",
            "check-3",
        ] {
            assert!(!offered(check), "{check}");
        }
        assert!(!running("en", &update(Phase::Secrets, 0, 1)).sign_in_again);
        assert!(
            text("en", failure_body("secrets:keytar-unlisted")).contains("Sign in again"),
            "the advice names the button"
        );
        assert_eq!(
            page_slots("en")[1],
            ("sign-in-again", "Sign in again".to_owned())
        );
        for locale in memry_desktop::locale::SUPPORTED {
            let key = "system:migration.signInAgain";
            assert_ne!(text(locale, key), key, "{locale}");
        }
    }

    #[test]
    fn every_failing_check_has_advice_in_every_locale() {
        let checks = [
            "electron-running",
            "disk-space",
            "electron-schema",
            "shared-store",
            "vault-unreachable",
            "secrets:read",
            "unfinished-tag-rename",
            "io",
            "source-changed",
            "core-file-exists",
            "malformed-row",
            "delete-without-device",
            "unreadable-journal-day",
            "undrained-journal-day",
            "secrets:device_key_mismatch",
            "secrets:KeyVerifierMismatch",
            "secrets:target-occupied",
            "secrets:unreadable",
            "secrets:keytar-unlisted",
            "check-3",
        ];
        for locale in memry_desktop::locale::SUPPORTED {
            for check in checks {
                let key = failure_body(check);
                assert_ne!(i18n::t(locale, key, &Args::new()), key, "{locale} {check}");
            }
        }
    }

    /// Sign-out clears the previous app's sync device and only the open vault's queue, so a
    /// clockless delete in another vault syncs only after the user signs in again and opens
    /// that vault: the previous app syncs only the open vault (#6285).
    #[test]
    fn a_delete_without_a_device_tells_the_user_to_sign_in_and_open_its_vault() {
        let advice = text("en", failure_body("delete-without-device"));
        assert!(
            advice.contains("sign in, open the vault that had the deletion, let it finish syncing"),
            "{advice}"
        );
    }

    fn journal_refusal(check: &str, day_files: Vec<String>) -> MigrationFailure {
        MigrationFailure {
            check: check.to_owned(),
            details: "journal day".to_owned(),
            day_files,
        }
    }

    /// #6224: a vault with many refused days names five of them and counts the rest.
    #[test]
    fn a_journal_day_refusal_names_five_files_and_counts_the_rest() {
        let files: Vec<String> = (1..=12)
            .map(|day| format!("/vaults/Home/journal/2026-02-{day:02}.md"))
            .collect();
        for check in ["unreadable-journal-day", "undrained-journal-day"] {
            let status = failed("en", &journal_refusal(check, files.clone()));
            let listed = files[..5].join(", ");
            assert!(
                status.body.contains(&format!("{listed}, and 7 more")),
                "{check}: {}",
                status.body
            );
            assert!(!status.body.contains(&files[5]), "{check}: {}", status.body);
        }
        let five = failed(
            "en",
            &journal_refusal("undrained-journal-day", files[..5].to_vec()),
        );
        assert!(five.body.contains(&files[..5].join(", ")), "{}", five.body);
        assert!(!five.body.contains("more"), "{}", five.body);
    }

    /// #6224: a journal day refusal without day files reads as a sentence, not "yet: .".
    #[test]
    fn a_journal_day_refusal_without_files_has_no_empty_list() {
        for check in ["unreadable-journal-day", "undrained-journal-day"] {
            for locale in memry_desktop::locale::SUPPORTED {
                let status = failed(locale, &journal_refusal(check, Vec::new()));
                assert!(!status.body.contains("{file}"), "{locale} {check}");
                assert!(
                    !status.body.contains(": ."),
                    "{locale} {check}: {}",
                    status.body
                );
                assert!(
                    !status.body.contains("：。"),
                    "{locale} {check}: {}",
                    status.body
                );
            }
        }
        let undrained = failed("en", &journal_refusal("undrained-journal-day", Vec::new()));
        assert_eq!(
            undrained.body,
            "A journal day has changes that haven't synced yet. Open the previous MemryNote \
             app while online, let it finish syncing, quit it, then try again."
        );
    }

    /// Each check 37e2 names gets its own advice, not the general one.
    #[test]
    fn named_checks_get_their_own_advice() {
        let general = [
            "system:migration.failed.verification",
            "system:migration.failed.secrets",
        ];
        for check in [
            "io",
            "source-changed",
            "core-file-exists",
            "malformed-row",
            "delete-without-device",
            "unreadable-journal-day",
            "undrained-journal-day",
            "secrets:device_key_mismatch",
            "secrets:KeyVerifierMismatch",
            "secrets:target-occupied",
        ] {
            assert!(!general.contains(&failure_body(check)), "{check}");
        }
        assert_eq!(failure_body("import"), general[0]);
        assert_eq!(failure_body("secrets:read"), general[1]);
    }

    /// An unfinished tag rename sends the user to the previous app to open the vault once, with
    /// Try again and no way to continue without the import.
    #[test]
    fn an_unfinished_tag_rename_tells_the_user_to_open_the_vault_in_the_previous_app() {
        let failure = MigrationFailure {
            check: "unfinished-tag-rename".to_owned(),
            details: "A tag rename in this vault has not finished.".to_owned(),
            day_files: Vec::new(),
        };
        let status = failed("en", &failure);
        assert_eq!(
            status.body,
            "The previous MemryNote app hasn't finished updating a vault. Update that app, open \
             the vault in it once, quit it, then try again."
        );
        assert_eq!(status.state, MigrationState::Failed);
        assert_eq!(page_slots("en")[0], ("retry", "Try again".to_owned()));
    }

    /// A journal day refusal gets its own check and advice that names the day file in its
    /// vault, so the user knows which file to fix or which day to let sync.
    #[test]
    fn a_journal_day_refusal_names_its_day_file() {
        let vault = |source| RunError::Vault {
            vault: "/vaults/Home".to_owned(),
            source,
        };
        let file = Path::new("/vaults/Home")
            .join("journal")
            .join("2026-02-01.md")
            .display()
            .to_string();
        let cases = [
            (
                ImportError::UnreadableJournalDay {
                    day_files: vec!["journal/2026-02-01.md".to_owned()],
                },
                "unreadable-journal-day",
                "system:migration.failed.unreadableJournalDay",
            ),
            (
                ImportError::UndrainedJournalDay {
                    foreign_ids: vec!["f".to_owned()],
                    day_files: vec!["journal/2026-02-01.md".to_owned()],
                },
                "undrained-journal-day",
                "system:migration.failed.undrainedJournalDay",
            ),
        ];
        for (source, check, key) in cases {
            let status = failed("en", &MigrationFailure::from(&vault(source)));
            assert_eq!(status.check.as_deref(), Some(check));
            assert!(status.body.contains(&file), "{check}: {}", status.body);
            assert_eq!(failure_body(check), key);
        }
    }

    #[test]
    fn arabic_copy_is_arabic() {
        let status = running("ar", &update(Phase::Secrets, 0, 1));
        assert_ne!(
            status.title,
            running("en", &update(Phase::Secrets, 0, 1)).title
        );
    }
}
