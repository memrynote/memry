//! The `--stdin-json` input (#4862): the user text a launcher passes on stdin as JSON, so it never
//! meets the argv grammar. The shape is `{ "positionals"?: string[], "flags"?: { "<name>": string |
//! string[] } }`. The positionals follow the argv positionals, each flag's values follow its argv
//! values, and every value is kept as written: `--x` and `true` are text, not a flag or a boolean.

use std::collections::HashSet;
use std::fmt;
use std::io::Read;

use serde::Deserialize;
use serde::de::{self, Deserializer, MapAccess, SeqAccess, Visitor};

use super::ParsedCli;
use crate::CliError;

/// The most bytes the input may hold. A launcher passes a note body whole, and JSON escaping can
/// double its size, so a 1 MB body sits far inside. The read stops one byte past the cap, so no
/// input takes more memory than this.
pub const MAX_BYTES: u64 = 64 * 1024 * 1024;

/// The most flag names the input may hold. A command reads a few dozen at most, and each name is
/// looked up among the others when it is merged, so the cap bounds that work too.
const MAX_FLAGS: usize = 1000;

/// Reads `input` to its end and merges it into `parsed`. Every failure is
/// `Invalid --stdin-json input: <reason>`, and a failed input changes nothing.
pub(super) fn merge(parsed: &mut ParsedCli, input: impl Read) -> Result<(), CliError> {
    let input = read(input, MAX_BYTES)
        .and_then(|bytes| decode(&bytes))
        .map_err(|reason| CliError(format!("Invalid --stdin-json input: {reason}")))?;
    parsed.positionals.extend(input.positionals);
    for (name, values) in input.flags.0 {
        for value in values {
            parsed.flags.push(name.clone(), value);
        }
    }
    Ok(())
}

/// The bytes of `input`, refused past `max` before more than `max + 1` of them are read.
fn read(input: impl Read, max: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    input
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("stdin cannot be read ({error})"))?;
    if bytes.len() as u64 > max {
        return Err(format!("more than {max} bytes"));
    }
    Ok(bytes)
}

fn decode(bytes: &[u8]) -> Result<Input, String> {
    let text = std::str::from_utf8(bytes).map_err(|error| format!("not UTF-8 ({error})"))?;
    let Object(input) = serde_json::from_str(text).map_err(|error| error.to_string())?;
    for (name, _) in &input.flags.0 {
        match name.as_str() {
            "" => return Err("a flag name is empty".into()),
            // The globals are read before the command's flags, so here they would be flags no
            // command reads: a `vault` would run the command on the default vault instead.
            "vault" | "json" | "stdin-json" => {
                return Err(format!("--{name} is a global flag; pass it in argv"));
            }
            name if name.starts_with('-') => {
                return Err(format!(
                    "flag name {name:?} starts with \"-\"; give it without the dashes"
                ));
            }
            _ => {}
        }
    }
    Ok(input)
}

/// The input as a JSON object only. A derived struct also reads a JSON array by position, so
/// `[["text"]]` would pass as positionals; this wrapper refuses every shape but an object.
struct Object(Input);

impl<'de> Deserialize<'de> for Object {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Fields;

        impl<'de> Visitor<'de> for Fields {
            type Value = Object;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object with \"positionals\" and \"flags\"")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Object, A::Error> {
                Input::deserialize(de::value::MapAccessDeserializer::new(map)).map(Object)
            }
        }

        deserializer.deserialize_map(Fields)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    #[serde(default)]
    positionals: Vec<String>,
    #[serde(default)]
    flags: InputFlags,
}

/// The `flags` object in its order. A name given twice is refused: a JSON parser keeps one of the
/// two values, and the other would be lost.
#[derive(Default)]
struct InputFlags(Vec<(String, Vec<String>)>);

impl<'de> Deserialize<'de> for InputFlags {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Names;

        impl<'de> Visitor<'de> for Names {
            type Value = InputFlags;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object of flag names")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<InputFlags, A::Error> {
                let mut seen = HashSet::new();
                let mut flags = Vec::new();
                while let Some(name) = map.next_key::<String>()? {
                    if flags.len() == MAX_FLAGS {
                        return Err(de::Error::custom(format!("more than {MAX_FLAGS} flags")));
                    }
                    if !seen.insert(name.clone()) {
                        return Err(de::Error::custom(format!(
                            "flag {name:?} is given twice; pass its values as one list"
                        )));
                    }
                    let Values(values) = map.next_value()?;
                    flags.push((name, values));
                }
                Ok(InputFlags(flags))
            }
        }

        deserializer.deserialize_map(Names)
    }
}

/// One flag's values: a string, or a list of strings for a flag given more than once. An empty
/// list sets nothing.
struct Values(Vec<String>);

impl<'de> Deserialize<'de> for Values {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Strings;

        impl<'de> Visitor<'de> for Strings {
            type Value = Values;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a string or a list of strings")
            }

            fn visit_str<E: de::Error>(self, value: &str) -> Result<Values, E> {
                Ok(Values(vec![value.to_owned()]))
            }

            fn visit_string<E: de::Error>(self, value: String) -> Result<Values, E> {
                Ok(Values(vec![value]))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Values, A::Error> {
                let mut values = Vec::new();
                while let Some(value) = seq.next_element::<String>()? {
                    values.push(value);
                }
                Ok(Values(values))
            }
        }

        deserializer.deserialize_any(Strings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::parse_cli;

    fn merged(args: &[&str], input: &str) -> Result<ParsedCli, String> {
        let mut parsed = parse_cli(&args.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>());
        merge(&mut parsed, input.as_bytes())
            .map(|()| parsed)
            .map_err(|CliError(message)| message)
    }

    fn refused(input: &str) -> String {
        let message = merged(&["inbox", "capture"], input).expect_err(input);
        message
            .strip_prefix("Invalid --stdin-json input: ")
            .unwrap_or_else(|| panic!("{input}: {message}"))
            .to_owned()
    }

    #[test]
    fn values_that_look_like_flags_or_true_are_text() {
        let parsed = merged(
            &["notes", "create"],
            r#"{"positionals":["--json is a flag","--vault","true"],
                "flags":{"content":"--yes","title":"true","folder":"--"}}"#,
        )
        .unwrap();
        assert_eq!(parsed.positionals, ["--json is a flag", "--vault", "true"]);
        assert_eq!(parsed.flags.list("content"), ["--yes"]);
        assert_eq!(parsed.flags.list("title"), ["true"]);
        assert_eq!(parsed.flags.list("folder"), ["--"]);
        assert!(!parsed.flags.has("yes") && !parsed.flags.has("json"));
        assert!(!parsed.json);
        assert_eq!(parsed.vault_path, None);
    }

    #[test]
    fn input_follows_the_argv_and_never_names_the_command() {
        let parsed = merged(&["inbox"], r#"{"positionals":["capture","text"]}"#).unwrap();
        assert_eq!(parsed.command.as_deref(), Some("inbox"));
        assert_eq!(parsed.subcommand, None);
        assert_eq!(parsed.positionals, ["capture", "text"]);
        let parsed = merged(
            &["inbox", "capture", "first", "--tag", "a"],
            r#"{"positionals":["second"],"flags":{"tag":["b","--c"],"title":"stdin"}}"#,
        )
        .unwrap();
        assert_eq!(parsed.subcommand.as_deref(), Some("capture"));
        assert_eq!(parsed.positionals, ["first", "second"]);
        assert_eq!(parsed.flags.list("tag"), ["a", "b", "--c"]);
        assert_eq!(parsed.flags.get("title"), Some("stdin"));
    }

    #[test]
    fn missing_or_empty_parts_add_nothing() {
        for input in [
            "{}",
            " {\"positionals\":[],\"flags\":{}}\n",
            r#"{"flags":{"tag":[]}}"#,
        ] {
            let parsed = merged(&["inbox", "list"], input).unwrap();
            assert_eq!(
                parsed,
                parse_cli(&["inbox".into(), "list".into()]),
                "{input}"
            );
        }
    }

    #[test]
    fn malformed_input_is_refused() {
        assert_eq!(refused(""), "EOF while parsing a value at line 1 column 0");
        assert_eq!(
            refused("{"),
            "EOF while parsing an object at line 1 column 1"
        );
        assert_eq!(refused("{} {}"), "trailing characters at line 1 column 4");
        let mut parsed = parse_cli(&["inbox".into(), "list".into()]);
        let CliError(message) =
            merge(&mut parsed, &b"{\"positionals\":[\"\xff\"]}"[..]).unwrap_err();
        assert!(
            message.starts_with("Invalid --stdin-json input: not UTF-8"),
            "{message}"
        );
    }

    #[test]
    fn a_wrong_shape_is_refused() {
        let expected = "an object with \"positionals\" and \"flags\"";
        for input in ["[]", r#"[["a"]]"#, "null", "\"text\"", "1"] {
            assert!(refused(input).contains(expected), "{input}");
        }
        for (input, reason) in [
            (r#"{"positional":["x"]}"#, "unknown field `positional`"),
            (r#"{"positionals":"x"}"#, "expected a sequence"),
            (r#"{"positionals":null}"#, "expected a sequence"),
            (r#"{"positionals":[1]}"#, "expected a string"),
            (
                r#"{"positionals":[],"positionals":[]}"#,
                "duplicate field `positionals`",
            ),
            (r#"{"flags":[]}"#, "expected an object of flag names"),
            (
                r#"{"flags":{"tag":1}}"#,
                "expected a string or a list of strings",
            ),
            (
                r#"{"flags":{"tag":true}}"#,
                "expected a string or a list of strings",
            ),
            (
                r#"{"flags":{"tag":null}}"#,
                "expected a string or a list of strings",
            ),
            (r#"{"flags":{"tag":[["a"]]}}"#, "expected a string"),
            (
                r#"{"flags":{"tag":"a","tag":"b"}}"#,
                "flag \"tag\" is given twice",
            ),
            (r#"{"flags":{"":"x"}}"#, "a flag name is empty"),
            (
                r#"{"flags":{"--tag":"x"}}"#,
                "flag name \"--tag\" starts with \"-\"",
            ),
            (r#"{"flags":{"vault":"/v"}}"#, "--vault is a global flag"),
            (r#"{"flags":{"json":"true"}}"#, "--json is a global flag"),
            (
                r#"{"flags":{"stdin-json":"x"}}"#,
                "--stdin-json is a global flag",
            ),
        ] {
            let message = refused(input);
            assert!(message.contains(reason), "{input}: {message}");
        }
    }

    #[test]
    fn deep_nesting_is_refused_without_recursing() {
        let input = format!(r#"{{"flags":{{"tag":{}}}}}"#, "[".repeat(100_000));
        assert!(refused(&input).contains("expected a string"));
    }

    #[test]
    fn the_flag_count_is_capped() {
        let flags = |count: usize| {
            let names: Vec<String> = (0..count).map(|n| format!("\"f{n}\":\"v\"")).collect();
            format!("{{\"flags\":{{{}}}}}", names.join(","))
        };
        let parsed = merged(&["notes", "list"], &flags(MAX_FLAGS)).unwrap();
        assert_eq!(parsed.flags.get(&format!("f{}", MAX_FLAGS - 1)), Some("v"));
        let message = refused(&flags(MAX_FLAGS + 1));
        assert!(
            message.starts_with(&format!("more than {MAX_FLAGS} flags at line 1")),
            "{message}"
        );
    }

    #[test]
    fn the_read_stops_past_the_cap() {
        assert_eq!(read(&b"12345678"[..], 8).unwrap(), b"12345678");
        assert_eq!(read(&b"123456789"[..], 8).unwrap_err(), "more than 8 bytes");
        // Blank input: without the cap it would fail as empty JSON instead.
        let mut parsed = parse_cli(&[]);
        let input = std::io::repeat(b' ').take(MAX_BYTES + 1);
        let CliError(message) = merge(&mut parsed, input).unwrap_err();
        assert_eq!(
            message,
            format!("Invalid --stdin-json input: more than {MAX_BYTES} bytes")
        );
    }
}
