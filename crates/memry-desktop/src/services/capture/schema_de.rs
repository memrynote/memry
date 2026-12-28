//! Single-pass `serde::DeserializeSeed` visitors for `/capture` payloads.

use std::fmt;
use std::marker::PhantomData;

use memry_core::domain::inbox::ingest::{
    InboxArticle, InboxArticleProperties, InboxExtractionStatus,
};
use serde::de::{self, Deserialize, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, Visitor};

use super::ingest::decode_data_url_payload;
use super::schema::{
    ArticleCapture, DecodedDataUrl, MODES, ParsedCapture, parse_bounded_str,
    parse_extraction_status, parse_url_str,
};

pub(super) fn parse_str_decoded(json: &str) -> Option<ParsedCapture> {
    let mut de = serde_json::Deserializer::from_str(json);
    let capture = CaptureSeed::<DecodedMode>(PhantomData)
        .deserialize(&mut de)
        .ok()?;
    de.end().ok()?;
    Some(capture)
}

pub(super) fn parse_str_raw(json: &str) -> Option<ArticleCapture> {
    let mut de = serde_json::Deserializer::from_str(json);
    let capture = CaptureSeed::<RawStringMode>(PhantomData)
        .deserialize(&mut de)
        .ok()?;
    de.end().ok()?;
    Some(capture)
}

trait DataUrlMode {
    type Output;
    type DataUrl;
    fn read_data_url<'de, A: MapAccess<'de>>(
        map: &mut A,
        expected_mime: Option<&'static str>,
    ) -> Result<Self::DataUrl, A::Error>;
    #[allow(clippy::too_many_arguments)]
    fn build(
        article: InboxArticle,
        screenshot: Option<Self::DataUrl>,
        pdf: Option<Self::DataUrl>,
        pdf_filename: Option<String>,
        tags: Option<Vec<String>>,
        force: bool,
        folder: Option<String>,
        vault_id: Option<String>,
    ) -> Self::Output;
}

struct DecodedMode;
impl DataUrlMode for DecodedMode {
    type Output = ParsedCapture;
    type DataUrl = DecodedDataUrl;

    fn read_data_url<'de, A: MapAccess<'de>>(
        map: &mut A,
        expected_mime: Option<&'static str>,
    ) -> Result<DecodedDataUrl, A::Error> {
        map.next_value_seed(DecodedDataUrlSeed { expected_mime })
    }

    fn build(
        article: InboxArticle,
        screenshot: Option<DecodedDataUrl>,
        pdf: Option<DecodedDataUrl>,
        pdf_filename: Option<String>,
        tags: Option<Vec<String>>,
        force: bool,
        folder: Option<String>,
        vault_id: Option<String>,
    ) -> ParsedCapture {
        ParsedCapture {
            article,
            screenshot,
            pdf,
            pdf_filename,
            tags,
            force,
            folder,
            vault_id,
        }
    }
}

struct RawStringMode;
impl DataUrlMode for RawStringMode {
    type Output = ArticleCapture;
    type DataUrl = String;

    fn read_data_url<'de, A: MapAccess<'de>>(
        map: &mut A,
        _expected_mime: Option<&'static str>,
    ) -> Result<String, A::Error> {
        map.next_value::<String>()
    }

    fn build(
        article: InboxArticle,
        screenshot_data_url: Option<String>,
        pdf_data_url: Option<String>,
        pdf_filename: Option<String>,
        tags: Option<Vec<String>>,
        force: bool,
        folder: Option<String>,
        vault_id: Option<String>,
    ) -> ArticleCapture {
        ArticleCapture {
            article,
            screenshot_data_url,
            pdf_data_url,
            pdf_filename,
            tags,
            force,
            folder,
            vault_id,
        }
    }
}

enum PropField {
    Title,
    Source,
    Author,
    Published,
    Created,
    Description,
    Other,
}

impl<'de> Deserialize<'de> for PropField {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = PropField;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("properties field")
            }
            fn visit_str<E>(self, v: &str) -> Result<PropField, E> {
                Ok(match v {
                    "title" => PropField::Title,
                    "source" => PropField::Source,
                    "author" => PropField::Author,
                    "published" => PropField::Published,
                    "created" => PropField::Created,
                    "description" => PropField::Description,
                    _ => PropField::Other,
                })
            }
        }
        d.deserialize_identifier(V)
    }
}

struct PropertiesSeed;

impl<'de> DeserializeSeed<'de> for PropertiesSeed {
    type Value = InboxArticleProperties;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = InboxArticleProperties;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("properties object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut title = None;
                let mut source = None;
                let mut author = None;
                let mut published = None;
                let mut created = None;
                let mut description = None;
                while let Some(field) = map.next_key::<PropField>()? {
                    match field {
                        PropField::Title => title = Some(map.next_value::<String>()?),
                        PropField::Source => source = Some(map.next_value::<String>()?),
                        PropField::Author => author = Some(map.next_value::<String>()?),
                        PropField::Published => published = Some(map.next_value::<String>()?),
                        PropField::Created => created = Some(map.next_value::<String>()?),
                        PropField::Description => description = Some(map.next_value::<String>()?),
                        PropField::Other => {
                            let _: IgnoredAny = map.next_value()?;
                        }
                    }
                }
                Ok(InboxArticleProperties {
                    title: title.ok_or_else(|| de::Error::missing_field("title"))?,
                    source: source.ok_or_else(|| de::Error::missing_field("source"))?,
                    author,
                    published,
                    created: created.ok_or_else(|| de::Error::missing_field("created"))?,
                    description,
                })
            }
        }
        d.deserialize_map(V)
    }
}

enum CaptureField {
    Url,
    Mode,
    ExtractionStatus,
    ContentMarkdown,
    Excerpt,
    Properties,
    HeroImage,
    ScreenshotDataUrl,
    PdfDataUrl,
    PdfFilename,
    Tags,
    Force,
    Folder,
    VaultId,
    Other,
}

impl<'de> Deserialize<'de> for CaptureField {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = CaptureField;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("capture field")
            }
            fn visit_str<E>(self, v: &str) -> Result<CaptureField, E> {
                Ok(match v {
                    "url" => CaptureField::Url,
                    "mode" => CaptureField::Mode,
                    "extractionStatus" => CaptureField::ExtractionStatus,
                    "contentMarkdown" => CaptureField::ContentMarkdown,
                    "excerpt" => CaptureField::Excerpt,
                    "properties" => CaptureField::Properties,
                    "heroImage" => CaptureField::HeroImage,
                    "screenshotDataUrl" => CaptureField::ScreenshotDataUrl,
                    "pdfDataUrl" => CaptureField::PdfDataUrl,
                    "pdfFilename" => CaptureField::PdfFilename,
                    "tags" => CaptureField::Tags,
                    "force" => CaptureField::Force,
                    "folder" => CaptureField::Folder,
                    "vaultId" => CaptureField::VaultId,
                    _ => CaptureField::Other,
                })
            }
        }
        d.deserialize_identifier(V)
    }
}

struct DecodedDataUrlSeed {
    expected_mime: Option<&'static str>,
}

impl<'de> DeserializeSeed<'de> for DecodedDataUrlSeed {
    type Value = DecodedDataUrl;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<DecodedDataUrl, D::Error> {
        struct V(Option<&'static str>);
        impl Visitor<'_> for V {
            type Value = DecodedDataUrl;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("data URL string")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<DecodedDataUrl, E> {
                Ok(decode_data_url_payload(v, self.0))
            }
        }
        d.deserialize_str(V(self.expected_mime))
    }
}

struct BoundedStrSeed(usize, usize);

impl<'de> DeserializeSeed<'de> for BoundedStrSeed {
    type Value = String;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<String, D::Error> {
        struct V(usize, usize);
        impl Visitor<'_> for V {
            type Value = String;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("bounded string")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<String, E> {
                parse_bounded_str(v, self.0, self.1)
                    .ok_or_else(|| de::Error::custom("string out of bounds"))
            }
        }
        d.deserialize_str(V(self.0, self.1))
    }
}

struct UrlStrSeed;

impl<'de> DeserializeSeed<'de> for UrlStrSeed {
    type Value = String;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<String, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = String;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("URL string")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<String, E> {
                parse_url_str(v).ok_or_else(|| de::Error::custom("invalid URL"))
            }
        }
        d.deserialize_str(V)
    }
}

struct ModeSeed;

impl<'de> DeserializeSeed<'de> for ModeSeed {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = ();
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("capture mode")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<(), E> {
                MODES
                    .contains(&v)
                    .then_some(())
                    .ok_or_else(|| de::Error::custom("invalid mode"))
            }
        }
        d.deserialize_str(V)
    }
}

struct ExtractionStatusSeed;

impl<'de> DeserializeSeed<'de> for ExtractionStatusSeed {
    type Value = InboxExtractionStatus;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = InboxExtractionStatus;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("extraction status")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                parse_extraction_status(v)
                    .ok_or_else(|| de::Error::custom("invalid extractionStatus"))
            }
        }
        d.deserialize_str(V)
    }
}

struct CaptureSeed<M>(PhantomData<M>);

impl<'de, M: DataUrlMode> DeserializeSeed<'de> for CaptureSeed<M> {
    type Value = M::Output;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<M::Output, D::Error> {
        struct V<M>(PhantomData<M>);
        impl<'de, M: DataUrlMode> Visitor<'de> for V<M> {
            type Value = M::Output;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("capture object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<M::Output, A::Error> {
                let mut url = None;
                let mut mode = None;
                let mut extraction_status = None;
                let mut content_markdown = None;
                let mut excerpt = None;
                let mut properties = None;
                let mut hero_image = None;
                let mut screenshot = None;
                let mut pdf = None;
                let mut pdf_filename = None;
                let mut tags = None;
                let mut force = false;
                let mut folder = None;
                let mut vault_id = None;
                while let Some(field) = map.next_key::<CaptureField>()? {
                    match field {
                        CaptureField::Url => url = Some(map.next_value_seed(UrlStrSeed)?),
                        CaptureField::Mode => mode = Some(map.next_value_seed(ModeSeed)?),
                        CaptureField::ExtractionStatus => {
                            extraction_status = Some(map.next_value_seed(ExtractionStatusSeed)?);
                        }
                        CaptureField::ContentMarkdown => {
                            content_markdown = Some(map.next_value::<String>()?);
                        }
                        CaptureField::Excerpt => excerpt = Some(map.next_value::<String>()?),
                        CaptureField::Properties => {
                            properties = Some(map.next_value_seed(PropertiesSeed)?);
                        }
                        CaptureField::HeroImage => hero_image = Some(map.next_value::<String>()?),
                        CaptureField::ScreenshotDataUrl => {
                            screenshot = Some(M::read_data_url(&mut map, None)?);
                        }
                        CaptureField::PdfDataUrl => {
                            pdf = Some(M::read_data_url(&mut map, Some("application/pdf"))?);
                        }
                        CaptureField::PdfFilename => {
                            pdf_filename = Some(map.next_value_seed(BoundedStrSeed(0, 255))?);
                        }
                        CaptureField::Tags => tags = Some(map.next_value::<Vec<String>>()?),
                        CaptureField::Force => force = map.next_value::<bool>()?,
                        CaptureField::Folder => {
                            folder = Some(map.next_value_seed(BoundedStrSeed(1, 1024))?);
                        }
                        CaptureField::VaultId => {
                            vault_id = Some(map.next_value_seed(BoundedStrSeed(1, 128))?);
                        }
                        CaptureField::Other => {
                            let _: IgnoredAny = map.next_value()?;
                        }
                    }
                }
                mode.ok_or_else(|| de::Error::missing_field("mode"))?;
                let article = InboxArticle {
                    url: url.ok_or_else(|| de::Error::missing_field("url"))?,
                    content_markdown: content_markdown
                        .ok_or_else(|| de::Error::missing_field("contentMarkdown"))?,
                    excerpt: excerpt.ok_or_else(|| de::Error::missing_field("excerpt"))?,
                    extraction_status: extraction_status
                        .ok_or_else(|| de::Error::missing_field("extractionStatus"))?,
                    properties: properties.ok_or_else(|| de::Error::missing_field("properties"))?,
                    hero_image,
                };
                Ok(M::build(
                    article,
                    screenshot,
                    pdf,
                    pdf_filename,
                    tags,
                    force,
                    folder,
                    vault_id,
                ))
            }
        }
        d.deserialize_map(V::<M>(PhantomData))
    }
}
