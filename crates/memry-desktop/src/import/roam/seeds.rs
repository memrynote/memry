//! Depth-bounded `serde::de::DeserializeSeed` helpers for Roam JSON scalar/coerced fields.

use std::fmt;

use serde::de::{self, DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};

use super::stream::{BlockString, MAX_JSON_DEPTH, PageUid};
use crate::web::extract::utils::js;

/// Checks depth on every nested container so `disable_recursion_limit()` cannot overflow the
/// stack on deeply nested unknown fields.
#[derive(Clone, Copy)]
pub(super) struct BoundedIgnored(pub(super) usize);

impl<'de> DeserializeSeed<'de> for BoundedIgnored {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for BoundedIgnored {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_bool<E>(self, _: bool) -> Result<(), E> {
        Ok(())
    }
    fn visit_i64<E>(self, _: i64) -> Result<(), E> {
        Ok(())
    }
    fn visit_u64<E>(self, _: u64) -> Result<(), E> {
        Ok(())
    }
    fn visit_f64<E>(self, _: f64) -> Result<(), E> {
        Ok(())
    }
    fn visit_str<E>(self, _: &str) -> Result<(), E> {
        Ok(())
    }
    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while seq.next_element_seed(BoundedIgnored(self.0 + 1))?.is_some() {}
        Ok(())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(super) struct OptionalStringSeed(pub(super) usize);

impl<'de> DeserializeSeed<'de> for OptionalStringSeed {
    type Value = Option<String>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for OptionalStringSeed {
    type Value = Option<String>;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
        Ok(Some(v.to_owned()))
    }
    fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
        Ok(Some(v))
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element_seed(BoundedIgnored(self.0 + 1))?.is_some() {}
        Ok(None)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(None)
    }
}

#[derive(Clone, Copy)]
pub(super) struct TimeSeed(pub(super) usize);

impl<'de> DeserializeSeed<'de> for TimeSeed {
    type Value = Option<f64>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for TimeSeed {
    type Value = Option<f64>;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
        Ok(Some(v as f64))
    }
    fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Some(v as f64))
    }
    fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E> {
        Ok(Some(v))
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_str<E>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element_seed(BoundedIgnored(self.0 + 1))?.is_some() {}
        Ok(None)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(None)
    }
}

#[derive(Clone, Copy)]
pub(super) struct PageUidSeed(pub(super) usize);

impl<'de> DeserializeSeed<'de> for PageUidSeed {
    type Value = PageUid;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for PageUidSeed {
    type Value = PageUid;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(PageUid::None)
    }
    fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
        Ok(if v {
            PageUid::TruthyNonString
        } else {
            PageUid::None
        })
    }
    fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
        Ok(if v == 0 {
            PageUid::None
        } else {
            PageUid::TruthyNonString
        })
    }
    fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
        Ok(if v == 0 {
            PageUid::None
        } else {
            PageUid::TruthyNonString
        })
    }
    fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E> {
        Ok(if v == 0.0 || v.is_nan() {
            PageUid::None
        } else {
            PageUid::TruthyNonString
        })
    }
    fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
        Ok(PageUid::String(v.to_owned()))
    }
    fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
        Ok(PageUid::String(v))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element_seed(BoundedIgnored(self.0 + 1))?.is_some() {}
        Ok(PageUid::TruthyNonString)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(PageUid::TruthyNonString)
    }
}

#[derive(Clone, Copy)]
pub(super) struct BlockStringSeed(pub(super) usize);

impl<'de> DeserializeSeed<'de> for BlockStringSeed {
    type Value = BlockString;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for BlockStringSeed {
    type Value = BlockString;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(BlockString::Text(String::new()))
    }
    fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
        Ok(BlockString::Text(v.to_owned()))
    }
    fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
        Ok(BlockString::Text(v))
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
        Ok(BlockString::NotString)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
        Ok(BlockString::NotString)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
        Ok(BlockString::NotString)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
        Ok(BlockString::NotString)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element_seed(BoundedIgnored(self.0 + 1))?.is_some() {}
        Ok(BlockString::NotString)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(BlockString::NotString)
    }
}

#[derive(Clone, Copy)]
struct JsStringSeed(usize);

impl<'de> DeserializeSeed<'de> for JsStringSeed {
    type Value = String;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<String, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for JsStringSeed {
    type Value = String;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_unit<E>(self) -> Result<String, E> {
        Ok(String::new())
    }
    fn visit_bool<E>(self, v: bool) -> Result<String, E> {
        Ok(if v { "true" } else { "false" }.to_owned())
    }
    fn visit_i64<E>(self, v: i64) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn visit_u64<E>(self, v: u64) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn visit_f64<E>(self, v: f64) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn visit_str<E>(self, v: &str) -> Result<String, E> {
        Ok(v.to_owned())
    }
    fn visit_string<E>(self, v: String) -> Result<String, E> {
        Ok(v)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<String, A::Error> {
        let mut parts = Vec::new();
        while let Some(part) = seq.next_element_seed(JsStringSeed(self.0 + 1))? {
            parts.push(part);
        }
        Ok(parts.join(","))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<String, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok("[object Object]".to_owned())
    }
}

fn clamp_heading(n: f64) -> u8 {
    if n < 1.0 || n.is_nan() {
        0
    } else {
        n.min(6.0) as u8
    }
}

#[derive(Clone, Copy)]
pub(super) struct HeadingSeed(pub(super) usize);

impl<'de> DeserializeSeed<'de> for HeadingSeed {
    type Value = u8;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<u8, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for HeadingSeed {
    type Value = u8;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_unit<E>(self) -> Result<u8, E> {
        Ok(0)
    }
    fn visit_bool<E>(self, v: bool) -> Result<u8, E> {
        Ok(u8::from(v))
    }
    fn visit_i64<E>(self, v: i64) -> Result<u8, E> {
        Ok(clamp_heading(v as f64))
    }
    fn visit_u64<E>(self, v: u64) -> Result<u8, E> {
        Ok(clamp_heading(v as f64))
    }
    fn visit_f64<E>(self, v: f64) -> Result<u8, E> {
        Ok(clamp_heading(v))
    }
    fn visit_str<E>(self, v: &str) -> Result<u8, E> {
        Ok(if v.is_empty() {
            0
        } else {
            clamp_heading(js::to_number(v))
        })
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<u8, A::Error> {
        let mut parts = Vec::new();
        while let Some(part) = seq.next_element_seed(JsStringSeed(self.0 + 1))? {
            parts.push(part);
        }
        Ok(clamp_heading(js::to_number(&parts.join(","))))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<u8, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(0)
    }
}
