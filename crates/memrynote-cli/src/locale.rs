//! `locale get|set|list` (`runLocale`, `apps/cli/src/cli-commands-library.ts:84-98`; the service
//! is `createLocaleService` of `apps/cli/src/app-core/locale.ts`).
//!
//! `get` reads the vault's `general.language` from the app's settings, as `settings group`
//! does. `set` exits 1 with [`SET_REFUSED`] after the TypeScript's argument check (#3552, Kaan's
//! Q1 (b)).

use memry_desktop::locale::SUPPORTED;
use serde_json::Value;

use crate::context::VaultContext;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult};

pub const SET_REFUSED: &str = "Changing the language needs the desktop app: it switches the app's language and syncs it to your other devices. Change it in Memry's Settings.";

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        // `SUPPORTED_LOCALES` of `@memry/contracts/locale-api`, in its order.
        Some("list") => SUPPORTED
            .iter()
            .map(|locale| Value::from(*locale))
            .collect(),
        Some("get") => Value::from(get(vault)?),
        Some("set") => {
            require_first(&parsed.positionals, "locale code")?;
            return Err(SET_REFUSED.into());
        }
        _ => return Err("Usage: memrynote [--vault <path>] locale get|set|list".into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The stored language when it is a supported locale as spelled (`LocaleSchema`), else
/// `FALLBACK_LOCALE`.
fn get(vault: &VaultContext) -> Result<&'static str, CliError> {
    let general = memry_desktop::settings::peek_group(&vault.vault.settings_reader(), "general")
        .map_err(|error| CliError(error.to_string()))?;
    let language = general.get("language").and_then(Value::as_str);
    Ok(SUPPORTED
        .into_iter()
        .find(|locale| Some(*locale) == language)
        .unwrap_or(memry_desktop::i18n::FALLBACK))
}
