//! `YYYY-MM-DD HH:MM:SS.mmm [level] [scope] text`, the line `logger.ts` writes.

use std::fmt::{self, Write as _};

use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::{FmtContext, FormatEvent, FormatFields};
use tracing_subscriber::registry::LookupSpan;

use super::localtime;

pub(super) enum LineFormat {
    Plain,
    Ansi,
}

/// Collects the message, the `scope` field and every other field.
#[derive(Default)]
struct Fields {
    message: String,
    scope: Option<String>,
    rest: String,
}

impl Visit for Fields {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        match field.name() {
            "message" => {
                let _ = write!(self.message, "{value:?}");
            }
            "scope" => self.scope = Some(format!("{value:?}").trim_matches('"').to_owned()),
            name => {
                let _ = write!(self.rest, " {name}={value:?}");
            }
        }
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        match field.name() {
            "message" => self.message.push_str(value),
            "scope" => self.scope = Some(value.to_owned()),
            name => {
                let _ = write!(self.rest, " {name}={value}");
            }
        }
    }
}

impl<S, N> FormatEvent<S, N> for LineFormat
where
    S: Subscriber + for<'a> LookupSpan<'a>,
    N: for<'a> FormatFields<'a> + 'static,
{
    fn format_event(
        &self,
        _ctx: &FmtContext<'_, S, N>,
        mut writer: Writer<'_>,
        event: &Event<'_>,
    ) -> fmt::Result {
        let mut fields = Fields::default();
        event.record(&mut fields);
        let meta = event.metadata();
        let time = localtime::now().render();
        let scope = fields
            .scope
            .as_deref()
            .unwrap_or_else(|| meta.target().rsplit("::").next().unwrap_or(meta.target()));
        let (level, color) = match *meta.level() {
            Level::ERROR => ("error", "1;31"),
            Level::WARN => ("warn", "33"),
            Level::INFO => ("info", "32"),
            Level::DEBUG => ("debug", "35"),
            Level::TRACE => ("trace", "2"),
        };
        match self {
            Self::Plain => write!(writer, "{time} [{level}] [{scope}]"),
            Self::Ansi => write!(
                writer,
                "\x1b[2m{time}\x1b[0m \x1b[{color}m[{level}]\x1b[0m \x1b[36m[{scope}]\x1b[0m"
            ),
        }?;
        writeln!(writer, " {}{}", fields.message, fields.rest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log_lines(format: LineFormat) -> String {
        let file = tempfile::NamedTempFile::new().unwrap();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(Level::DEBUG)
            .with_writer(file.reopen().unwrap())
            .event_format(format)
            .finish();
        tracing::subscriber::with_default(subscriber, || {
            tracing::debug!(scope = "Startup", attempt = 1, "loading");
            tracing::info!(scope = "Startup", "ready");
            tracing::warn!(target: "memry_desktop_kernel::session", "hello");
            tracing::error!(scope = "Sync", "offline");
        });
        let output = std::fs::read_to_string(file.path()).unwrap();
        regex::Regex::new(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}")
            .unwrap()
            .replace_all(&output, "TIME")
            .into_owned()
    }

    #[test]
    fn terminal_styles_end_before_the_message_and_fields() {
        assert_eq!(
            log_lines(LineFormat::Ansi),
            concat!(
                "\x1b[2mTIME\x1b[0m \x1b[35m[debug]\x1b[0m \x1b[36m[Startup]\x1b[0m loading attempt=1\n",
                "\x1b[2mTIME\x1b[0m \x1b[32m[info]\x1b[0m \x1b[36m[Startup]\x1b[0m ready\n",
                "\x1b[2mTIME\x1b[0m \x1b[33m[warn]\x1b[0m \x1b[36m[session]\x1b[0m hello\n",
                "\x1b[2mTIME\x1b[0m \x1b[1;31m[error]\x1b[0m \x1b[36m[Sync]\x1b[0m offline\n",
            )
        );
    }

    #[test]
    fn a_line_has_timestamp_level_scope_and_text() {
        assert_eq!(
            log_lines(LineFormat::Plain),
            concat!(
                "TIME [debug] [Startup] loading attempt=1\n",
                "TIME [info] [Startup] ready\n",
                "TIME [warn] [session] hello\n",
                "TIME [error] [Sync] offline\n",
            )
        );
    }
}
