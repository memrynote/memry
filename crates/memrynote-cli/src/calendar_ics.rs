//! `calendar ics` (`runIcs`, `apps/cli/src/commands/calendar.ts:24-74`) on the app's feed owner
//! (`memry_desktop::calendar_providers::feeds::IcsFeeds`) under the domain open's device:
//! subscribe fetches and mirrors the feed as the app does, unsubscribe leaves the synced
//! tombstone, update renames or recolours, refresh fetches one feed now. Each prints the source
//! as `toSourceRecord` (`apps/cli/src/app-core/calendar-extras.ts:195`) did, its link masked to
//! its host as `calendar sources` prints it.

use std::io::Write;
use std::sync::Arc;

use memry_desktop::calendar_providers::feeds::{FeedsError, IcsFeeds};
use memry_desktop::calendar_providers::ics_fetch::{self, IcsFetcher};
use memry_desktop::session::HeadlessDomain;
use serde_json::{Value, json};

use crate::CliError;
use crate::agent::block_on;
use crate::calendar::{Calendar, calendar_error};
use crate::calendar_extras::source_json;
use crate::context::storage_error;
use crate::parse::ParsedCli;
use crate::values::require_first;

const USAGE: &str =
    "Usage: memrynote [--vault <path>] calendar ics subscribe|unsubscribe|update|refresh";

/// The app runs in another process and hears none of this: its feed list and calendar ranges
/// refetch on its own `calendar:changed` events and synced pages, or a remount once their 30 s
/// `staleTime` passed, so only a restart is sure to show the write.
const APP_NOTICE: &str = "If MemryNote is open, restart it to be sure its calendar and Settings > Calendar show this change: the app is not told about changes made here.";

/// A command-line process owns its open for the whole command, so a fetch never outlives it.
const LIVE: &(dyn Fn() -> bool + Sync) = &|| true;

pub(crate) fn run(
    parsed: &ParsedCli,
    calendar: &Calendar<'_>,
    domain: &HeadlessDomain,
) -> Result<Value, CliError> {
    let action = require_first(&parsed.positionals, "calendar ics action")?;
    let args = &parsed.positionals[1..];
    let flag = |key| parsed.flags.get(key);
    let open = calendar.open;
    let id = match action {
        "subscribe" => {
            let url = require_first(args, "calendar feed URL")?;
            // `title?.trim() || name`: a blank name takes the feed's own.
            let title = flag("name").map(str::trim).filter(|t| !t.is_empty());
            let feeds = feeds(domain)?;
            block_on(feeds.subscribe(LIVE, open, url, title))?
                .map_err(|e| feed_error(e, None))?
                .source_id
        }
        "unsubscribe" => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to unsubscribe from a calendar".into());
            }
            let id = require_first(args, "calendar source id")?;
            block_on(feeds(domain)?.unsubscribe(open, id))?.map_err(|e| feed_error(e, Some(id)))?;
            id.to_owned()
        }
        "update" => {
            let (name, color) = (flag("name"), flag("color"));
            if name.is_none() && color.is_none() {
                return Err("Pass --name and/or --color".into());
            }
            let id = require_first(args, "calendar source id")?;
            // `title?.trim() || source.title`: a blank name keeps the title.
            let name = name.map(str::trim).filter(|t| !t.is_empty());
            block_on(feeds(domain)?.update(open, id, name, color))?
                .map_err(|e| feed_error(e, Some(id)))?;
            id.to_owned()
        }
        "refresh" => {
            let id = require_first(args, "calendar source id")?;
            block_on(feeds(domain)?.refresh(LIVE, open, id))?
                .map_err(|e| feed_error(e, Some(id)))?;
            id.to_owned()
        }
        _ => return Err(USAGE.into()),
    };
    // Straight to the process's stderr, as the other calendar writes do: stdout keeps the
    // TypeScript's shape.
    let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
    let source = calendar.service.source(open, &id).map_err(calendar_error)?;
    Ok(json!({ "success": true, "source": source.map_or(Value::Null, source_json) }))
}

/// The app's feed owner under the device of `device-id.pub`; the open app's own runner and
/// pages hear nothing from it (see [`APP_NOTICE`]).
fn feeds(domain: &HeadlessDomain) -> Result<IcsFeeds, CliError> {
    let fetcher = IcsFetcher::new(memry_desktop::http::builder(), ics_fetch::TIMEOUT)
        .map_err(|error| CliError(format!("the calendar feed client could not start: {error}")))?;
    Ok(IcsFeeds::new(fetcher, domain.device(), Arc::new(|_| {})))
}

/// A feed's failure code as its message (`requireMutation` threw the result's `error`), and the
/// TypeScript's not-found words for a source that is not a live subscription. A subscribe names
/// no id: its argument is the feed link, which can carry a private feed's token.
fn feed_error(error: FeedsError, id: Option<&str>) -> CliError {
    match error {
        FeedsError::Feed(code) => CliError(code.as_str().to_owned()),
        FeedsError::NotFound(found) => CliError(format!(
            "Subscribed calendar not found: {}",
            id.unwrap_or(&found)
        )),
        FeedsError::Storage(error) => storage_error(error),
        other => CliError(other.to_string()),
    }
}
