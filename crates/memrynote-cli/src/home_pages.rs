//! `home-pages` (`runHomePages`, `apps/cli/src/commands/home-pages.ts`; the service is
//! `apps/cli/src/app-core/home-pages.ts`): the Home boards as the app reads them
//! ([`HomeBoards`]), on the domain open because the app builds its board reader under a device;
//! `list` and `get` only read.
//! Widgets and covers are edited in the app.

use memry_desktop::home::HomeBoards;
use memry_desktop::session::HeadlessDomain;

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote home-pages <list|get> [args]";

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref() {
        Some("list" | "get") => Opener::Domain(run),
        _ => Opener::Read(|_, _, _| Err(USAGE.into())),
    }
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let boards = HomeBoards::new(
        domain.open.path.clone(),
        vault.vault.home_pages_for(&domain.local_device),
    );
    let value = if parsed.subcommand.as_deref() == Some("list") {
        serde_json::to_value(boards.list().map_err(storage_error)?)
    } else {
        let id = require_first(&parsed.positionals, "home page id")?;
        match boards.get(id.to_owned()).map_err(storage_error)? {
            Some(board) => serde_json::to_value(board),
            None => return Err(format!("Home page not found: {id}").into()),
        }
    }
    .map_err(|error| CliError(error.to_string()))?;
    print(io, parsed.json, Some(&value));
    Ok(())
}

#[cfg(test)]
mod tests {
    /// `home-pages` reads through the app's domain owners.
    #[test]
    fn home_pages_open_the_domain() {
        assert!(matches!(
            crate::opener_of("home-pages list"),
            Some(crate::Opener::Domain(_))
        ));
    }
}
