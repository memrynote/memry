//! The argument helpers of `apps/cli/src/cli-support.ts:153-244`: `requireFirst`, `parseNumber`,
//! `parseObjectValue`, `parseCliValue`, `parseBooleanFlag` and `parsePositionFlags`, with
//! JavaScript's `Number(string)` and `JSON.parse` rules.

use serde_json::{Map, Value};

use crate::CliError;
use crate::parse::Flags;

/// `requireFirst`: the first positional, which must not be empty.
pub fn require_first<'a>(positionals: &'a [String], label: &str) -> Result<&'a str, CliError> {
    match positionals.first() {
        Some(value) if !value.is_empty() => Ok(value),
        _ => Err(format!("Missing {label}").into()),
    }
}

/// `parseNumber`: `fallback` without a value, else `Number(value)`, which must be finite.
pub fn parse_number(value: Option<&str>, fallback: f64) -> Result<f64, CliError> {
    let Some(value) = value else {
        return Ok(fallback);
    };
    let parsed = js_number(value);
    if parsed.is_finite() {
        Ok(parsed)
    } else {
        Err(format!("Invalid number: {value}").into())
    }
}

/// `parseObjectValue`: `parseCliValue(value ?? '')`, which must be a JSON object.
pub fn parse_object_value(
    value: Option<&str>,
    label: &str,
) -> Result<Map<String, Value>, CliError> {
    let value = value.unwrap_or_default();
    // `parseCliValue` turns these into a boolean, null or a number before `JSON.parse` sees them.
    let scalar = matches!(value, "true" | "false" | "null")
        || (!value.is_empty() && js_number(value).is_finite());
    match serde_json::from_str(value) {
        Ok(Value::Object(map)) if !scalar => Ok(map),
        _ => Err(format!("{label} must be a JSON object").into()),
    }
}

/// `parseCliValue`: `true`, `false` and `null` as themselves, a non-empty string `Number` reads
/// as that number, else `JSON.parse`, else the string.
pub fn parse_cli_value(value: &str) -> Value {
    match value {
        "true" => return Value::Bool(true),
        "false" => return Value::Bool(false),
        "null" => return Value::Null,
        _ => {}
    }
    let number = js_number(value);
    if !value.is_empty() && number.is_finite() {
        return serde_json::Number::from_f64(number).map_or(Value::Null, Value::Number);
    }
    serde_json::from_str(value).unwrap_or_else(|_| Value::String(value.to_owned()))
}

/// `parseBooleanFlag`: `None` without the flag; a bare flag is `true`; a value that
/// [`parse_cli_value`] does not read as a boolean is an error.
pub fn parse_boolean_flag(flags: &Flags, key: &str) -> Result<Option<bool>, CliError> {
    if !flags.has(key) {
        return Ok(None);
    }
    match parse_cli_value(flags.get(key).unwrap_or("true")) {
        Value::Bool(flag) => Ok(Some(flag)),
        _ => Err(format!("Invalid boolean: --{key}").into()),
    }
}

/// `parsePositionFlags`: every `--position` value through `parseNumber`.
pub fn parse_position_flags(flags: &Flags) -> Result<Vec<f64>, CliError> {
    flags
        .list("position")
        .iter()
        .map(|value| parse_number(Some(value), 0.0))
        .collect()
}

/// `Number(string)`: surrounding white space is ignored, an empty string is 0, `0x`, `0o` and
/// `0b` prefixes are integers, `Infinity` takes a sign, and anything else is a decimal literal
/// or `NaN`.
pub fn js_number(text: &str) -> f64 {
    let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(digits) = text.strip_prefix(prefix) {
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits
                .chars()
                .try_fold(0.0, |total: f64, c| {
                    c.to_digit(radix)
                        .map(|d| total * f64::from(radix) + f64::from(d))
                })
                .unwrap_or(f64::NAN);
        }
    }
    match text.trim_start_matches(['+', '-']) {
        "Infinity" if text.len() - "Infinity".len() <= 1 => {
            if text.starts_with('-') {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            }
        }
        _ if text
            .chars()
            .all(|c| c.is_ascii_digit() || "+-.eE".contains(c))
            && text.chars().any(|c| c.is_ascii_digit()) =>
        {
            text.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_follow_javascript() {
        for (text, want) in [
            ("", 0.0),
            ("  12 ", 12.0),
            ("1e3", 1000.0),
            (".5", 0.5),
            ("5.", 5.0),
            ("-2", -2.0),
            ("0x10", 16.0),
            ("0b101", 5.0),
            ("-Infinity", f64::NEG_INFINITY),
        ] {
            assert_eq!(js_number(text).to_bits(), want.to_bits(), "{text:?}");
        }
        for text in [
            "true", "1e", "inf", "NaN", "0x", "1_000", "--1", "0x1g", "e5",
        ] {
            assert!(js_number(text).is_nan(), "{text:?}");
        }
    }

    #[test]
    fn only_a_json_object_is_an_object_value() {
        assert!(parse_object_value(Some(r#"{"a":1}"#), "x").is_ok());
        for text in [
            None,
            Some(""),
            Some("[]"),
            Some("null"),
            Some("3"),
            Some("nope"),
        ] {
            assert_eq!(
                parse_object_value(text, "vault config").unwrap_err().0,
                "vault config must be a JSON object"
            );
        }
    }

    #[test]
    fn cli_values_follow_parse_cli_value() {
        for (text, want) in [
            ("true", serde_json::json!(true)),
            ("null", Value::Null),
            (" 12 ", serde_json::json!(12.0)),
            (r#"{"filters":{}}"#, serde_json::json!({ "filters": {} })),
            ("", Value::String(String::new())),
            ("{oops", Value::String("{oops".to_owned())),
        ] {
            assert_eq!(parse_cli_value(text), want, "{text:?}");
        }
    }

    #[test]
    fn a_boolean_flag_is_a_json_boolean() {
        let parsed = crate::parse::parse_cli(
            &["x", "y", "--a", "--b", "false", "--c", " true ", "--d", "1"].map(str::to_owned),
        );
        assert_eq!(parse_boolean_flag(&parsed.flags, "a"), Ok(Some(true)));
        assert_eq!(parse_boolean_flag(&parsed.flags, "b"), Ok(Some(false)));
        assert_eq!(parse_boolean_flag(&parsed.flags, "c"), Ok(Some(true)));
        assert_eq!(parse_boolean_flag(&parsed.flags, "none"), Ok(None));
        assert_eq!(
            parse_boolean_flag(&parsed.flags, "d").unwrap_err().0,
            "Invalid boolean: --d"
        );
    }

    #[test]
    fn invalid_numbers_name_the_value() {
        assert_eq!(parse_number(None, 200.0), Ok(200.0));
        assert_eq!(
            parse_number(Some("true"), 200.0).unwrap_err().0,
            "Invalid number: true"
        );
    }
}
