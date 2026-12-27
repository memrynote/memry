//! The reads of `ipc/inbox-query-handlers.ts` (`inbox/queries.ts`, `inbox/stats.ts`): jobs,
//! tags, stats, capture patterns, the stale threshold, the archive and the filing history. The
//! numbers are the core's; this module checks desktop's request schemas and shapes the answers
//! as desktop's handlers do.

use std::collections::{BTreeMap, HashMap};

use memry_core::api::errors::StorageError;
use memry_core::api::inbox_records::InboxTypeCount;
use memry_core::domain::app_settings::AppSettings;
use memry_core::domain::inbox::jobs::{InboxJob, InboxJobStatus};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    DEFAULT_STALE_DAYS, InboxItems, InboxListItemView, InboxListResponse, STALE_THRESHOLD_KEY,
    invalid, iso,
};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// `itemsByType`'s zeroed keys.
const STAT_TYPES: [&str; 7] = ["link", "note", "image", "voice", "clip", "pdf", "social"];

/// `InboxJobListSchema`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxJobListInput {
    #[serde(default)]
    #[specta(optional)]
    pub item_ids: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub statuses: Option<Vec<String>>,
}

/// Desktop's `InboxJob`. Dates are ISO 8601 in UTC.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxJobView {
    pub id: String,
    pub item_id: String,
    #[serde(rename = "type")]
    pub job_type: String,
    pub status: String,
    pub run_at: String,
    pub attempts: u32,
    pub max_attempts: u32,
    /// The core keeps no job payload or result: always `null`.
    pub payload: Option<Value>,
    pub result: Option<Value>,
    pub last_error: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// `InboxJobsResponse`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct InboxJobsResponse {
    pub jobs: Vec<InboxJobView>,
}

/// `{ tag, count }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct InboxTagCount {
    pub tag: String,
    pub count: u32,
}

/// `InboxAgeDistribution`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct InboxAgeDistribution {
    pub fresh: u32,
    pub aging: u32,
    pub stale: u32,
}

/// Desktop's `InboxStats`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxStatsView {
    pub total_items: u32,
    pub items_by_type: BTreeMap<String, u32>,
    pub stale_count: u32,
    pub snoozed_count: u32,
    pub processed_today: u32,
    pub captured_today: u32,
    /// Minutes.
    pub avg_time_to_process: u32,
    pub captured_this_week: u32,
    pub processed_this_week: u32,
    pub capture_process_ratio: f64,
    pub age_distribution: InboxAgeDistribution,
    pub oldest_item_days: i32,
    pub current_streak: u32,
}

/// One `typeDistribution` entry; `trend` is always `stable`, as desktop answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct InboxTypeShare {
    #[serde(rename = "type")]
    pub item_type: String,
    pub count: u32,
    pub percentage: u32,
    pub trend: String,
}

/// `{ domain, count }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct InboxDomainCount {
    pub domain: String,
    pub count: u32,
}

/// Desktop's `CapturePattern`: `timeHeatmap[hour][day]`, Monday = 0.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CapturePatternView {
    pub time_heatmap: Vec<Vec<u32>>,
    pub type_distribution: Vec<InboxTypeShare>,
    pub top_domains: Vec<InboxDomainCount>,
    pub top_tags: Vec<InboxTagCount>,
}

impl CapturePatternView {
    /// `emptyResult`.
    pub fn empty() -> Self {
        Self {
            time_heatmap: vec![vec![0; 7]; 24],
            type_distribution: Vec::new(),
            top_domains: Vec::new(),
            top_tags: Vec::new(),
        }
    }
}

/// `{ success }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct InboxSuccess {
    pub success: bool,
}

/// `ListArchivedSchema`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ListArchivedInput {
    #[serde(default)]
    #[specta(optional)]
    pub search: Option<String>,
    /// 1..=200, default 50.
    #[serde(default)]
    #[specta(optional)]
    pub limit: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub offset: Option<u32>,
}

/// `GetFilingHistorySchema`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FilingHistoryInput {
    /// 1..=100, default 20.
    #[serde(default)]
    #[specta(optional)]
    pub limit: Option<u32>,
}

/// Desktop's `FilingHistoryEntry`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FilingHistoryEntryView {
    pub id: String,
    pub item_id: String,
    pub item_type: String,
    pub item_title: String,
    pub filed_to: String,
    pub filed_action: String,
    pub filed_at: String,
    pub tags: Vec<String>,
}

/// `FilingHistoryResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct FilingHistoryResponse {
    pub entries: Vec<FilingHistoryEntryView>,
}

fn count(n: i64) -> u32 {
    u32::try_from(n).unwrap_or(0)
}

/// JavaScript's `parseInt(text, 10)`: optional leading space and sign, then the leading digits.
fn parse_int(text: &str) -> Option<i64> {
    let text = text.trim_start();
    let (negative, rest) = match text.as_bytes().first() {
        Some(b'-') => (true, &text[1..]),
        Some(b'+') => (false, &text[1..]),
        _ => (false, text),
    };
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let value = rest[..digits].parse::<i64>().ok()?;
    Some(if negative { -value } else { value })
}

/// `readStaleThreshold`: Electron's device-local `inbox.staleThresholdDays` row, as
/// `parseInt` reads it, when it is in 1..=365; else the default.
pub fn stale_threshold(settings: &AppSettings) -> i64 {
    match settings.get_local_text(STALE_THRESHOLD_KEY) {
        Ok(stored) => stored
            .as_deref()
            .and_then(parse_int)
            .filter(|days| (1..=365).contains(days))
            .unwrap_or(DEFAULT_STALE_DAYS),
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "stale threshold unreadable: the default holds");
            DEFAULT_STALE_DAYS
        }
    }
}

fn job_status(text: &str) -> Result<InboxJobStatus, StorageError> {
    Ok(match text {
        "pending" => InboxJobStatus::Pending,
        "running" => InboxJobStatus::Running,
        "complete" => InboxJobStatus::Complete,
        "failed" => InboxJobStatus::Failed,
        other => return Err(invalid(format!("`{other}` is not a job status"))),
    })
}

fn job_view(job: InboxJob) -> InboxJobView {
    InboxJobView {
        id: job.id,
        item_id: job.item_id,
        job_type: job.job_type.as_str().to_owned(),
        status: job.status.as_str().to_owned(),
        run_at: iso(job.next_run_at),
        attempts: count(job.attempts),
        max_attempts: count(job.max_attempts),
        payload: None,
        result: None,
        last_error: job.last_error,
        started_at: job.started_at.map(iso),
        completed_at: job.completed_at.map(iso),
        created_at: iso(job.created_at),
        updated_at: iso(job.updated_at),
    }
}

fn tag_counts(tags: Vec<InboxTypeCount>) -> Vec<InboxTagCount> {
    tags.into_iter()
        .map(|tag| InboxTagCount {
            tag: tag.item_type,
            count: count(tag.count),
        })
        .collect()
}

/// The ten most captured domains, ties in first-seen order (`toSorted` is stable).
fn top_domains(urls: &[String]) -> Vec<InboxDomainCount> {
    let mut counts: HashMap<String, (usize, u32)> = HashMap::new();
    for url in urls {
        let Ok(parsed) = url::Url::parse(url) else {
            continue;
        };
        let raw_host = parsed.host_str().unwrap_or_default();
        let host = raw_host.strip_prefix("www.").unwrap_or(raw_host);
        if let Some((_, n)) = counts.get_mut(host) {
            *n += 1;
        } else {
            let first_seen = counts.len();
            counts.insert(host.to_owned(), (first_seen, 1));
        }
    }
    let mut entries: Vec<(String, usize, u32)> = counts
        .into_iter()
        .map(|(domain, (first_seen, count))| (domain, first_seen, count))
        .collect();
    if entries.len() > 10 {
        entries.select_nth_unstable_by_key(10, |(_, first_seen, n)| {
            (std::cmp::Reverse(*n), *first_seen)
        });
        entries.truncate(10);
    }
    entries.sort_unstable_by_key(|(_, first_seen, n)| (std::cmp::Reverse(*n), *first_seen));
    entries
        .into_iter()
        .map(|(domain, _, count)| InboxDomainCount { domain, count })
        .collect()
}

impl InboxItems {
    /// `handleGetJobs`: most recently updated first.
    pub fn jobs(&self, input: InboxJobListInput) -> Result<InboxJobsResponse, StorageError> {
        let item_ids = input.item_ids.unwrap_or_default();
        if item_ids.len() > 200 {
            return Err(invalid("at most 200 item ids"));
        }
        let statuses = input.statuses.unwrap_or_default();
        if statuses.len() > 10 {
            return Err(invalid("at most 10 statuses"));
        }
        let statuses = statuses
            .iter()
            .map(|status| job_status(status))
            .collect::<Result<Vec<_>, _>>()?;
        let mut jobs = self.inbox.jobs(item_ids, statuses)?;
        jobs.sort_by_key(|job| std::cmp::Reverse(job.updated_at));
        Ok(InboxJobsResponse {
            jobs: jobs.into_iter().map(job_view).collect(),
        })
    }

    /// `handleGetTags`: every tag, folded, most used first.
    pub fn tags(&self) -> Result<Vec<InboxTagCount>, StorageError> {
        Ok(tag_counts(self.inbox.tags()?))
    }

    /// `handleGetStats` at the stored stale threshold.
    pub fn stats(&self) -> Result<InboxStatsView, StorageError> {
        let now = chrono::Utc::now().timestamp_millis();
        let stats = self.inbox.stats(now, self.stale_days)?;
        let mut items_by_type: BTreeMap<String, u32> = STAT_TYPES
            .iter()
            .map(|kind| ((*kind).to_owned(), 0))
            .collect();
        for kind in self.inbox.type_counts()? {
            if kind.count > 0 || STAT_TYPES.contains(&kind.item_type.as_str()) {
                items_by_type.insert(kind.item_type, count(kind.count));
            }
        }
        Ok(InboxStatsView {
            total_items: count(stats.total_items),
            items_by_type,
            stale_count: count(stats.stale_count),
            snoozed_count: count(stats.snoozed_count),
            processed_today: count(stats.processed_today),
            captured_today: count(stats.captured_today),
            avg_time_to_process: count(stats.avg_time_to_process_minutes),
            captured_this_week: count(stats.captured_this_week),
            processed_this_week: count(stats.processed_this_week),
            capture_process_ratio: stats.capture_process_ratio_tenths as f64 / 10.0,
            age_distribution: InboxAgeDistribution {
                fresh: count(stats.age_fresh),
                aging: count(stats.age_aging),
                stale: count(stats.age_stale),
            },
            oldest_item_days: i32::try_from(stats.oldest_item_days).unwrap_or(i32::MAX),
            current_streak: count(stats.current_streak),
        })
    }

    /// `handleGetPatterns` over the last 84 days.
    pub fn patterns(&self) -> Result<CapturePatternView, StorageError> {
        let now = chrono::Utc::now().timestamp_millis();
        let pattern = self.inbox.patterns(now)?;
        let mut tags = tag_counts(self.inbox.tags()?);
        tags.truncate(10);
        let urls = self.inbox.source_urls_since(now - 84 * DAY_MS)?;
        Ok(CapturePatternView {
            time_heatmap: pattern
                .heatmap
                .into_iter()
                .map(|row| row.into_iter().map(count).collect())
                .collect(),
            type_distribution: pattern
                .types
                .into_iter()
                .map(|share| InboxTypeShare {
                    item_type: share.item_type,
                    count: count(share.count),
                    percentage: count(share.percentage),
                    trend: "stable".to_owned(),
                })
                .collect(),
            top_domains: top_domains(&urls),
            top_tags: tags,
        })
    }

    /// `handleSetStaleThreshold`: clamped to 1..=365 and kept on this device as Electron's
    /// `setSetting` writes it. A failed write is logged and still answers `success`, as desktop's
    /// does.
    pub fn set_stale_threshold(&self, days: f64) -> InboxSuccess {
        if let Err(error) = self.save_stale_threshold(days) {
            tracing::warn!(scope = "Inbox", %error, "the stale threshold was not saved");
        }
        InboxSuccess { success: true }
    }

    /// [`Self::set_stale_threshold`]'s write, with its failure.
    pub fn save_stale_threshold(&self, days: f64) -> Result<(), StorageError> {
        self.local
            .set_local_text(STALE_THRESHOLD_KEY, &days.clamp(1.0, 365.0).to_string())
            .map(drop)
    }

    /// `handleGetStaleThreshold`.
    pub fn stale_threshold(&self) -> i64 {
        stale_threshold(&self.local)
    }

    /// `handleListArchived`: most recently archived first; `search` matches title or content.
    pub fn list_archived(
        &self,
        input: ListArchivedInput,
    ) -> Result<InboxListResponse, StorageError> {
        let limit = input.limit.unwrap_or(50);
        if !(1..=200).contains(&limit) {
            return Err(invalid("limit must be 1 to 200"));
        }
        let offset = input.offset.unwrap_or(0);
        let search = input.search.filter(|search| !search.is_empty());
        let (rows, total) =
            self.inbox
                .archived_page(search, i64::from(limit), i64::from(offset))?;
        let total = u32::try_from(total).unwrap_or(u32::MAX);
        let shape = self.shape();
        let items: Vec<InboxListItemView> =
            rows.into_iter().map(|row| shape.list_item(row)).collect();
        let shown = u32::try_from(items.len()).unwrap_or(u32::MAX);
        Ok(InboxListResponse {
            has_more: offset.saturating_add(shown) < total,
            items,
            total,
        })
    }

    /// `handleGetFilingHistory`: most recently filed first.
    pub fn filing_history(
        &self,
        input: FilingHistoryInput,
    ) -> Result<FilingHistoryResponse, StorageError> {
        let limit = input.limit.unwrap_or(20);
        if !(1..=100).contains(&limit) {
            return Err(invalid("limit must be 1 to 100"));
        }
        let entries = self
            .inbox
            .filing_history(i64::from(limit))?
            .into_iter()
            .map(|row| FilingHistoryEntryView {
                item_id: row.id.clone(),
                id: row.id,
                item_type: row.item_type,
                item_title: row.title,
                filed_to: row.filed_to.unwrap_or_default(),
                filed_action: row
                    .filed_action
                    .filter(|action| !action.is_empty())
                    .unwrap_or_else(|| "folder".to_owned()),
                filed_at: row.filed_at_ms.map(iso).unwrap_or_default(),
                tags: row.tags,
            })
            .collect();
        Ok(FilingHistoryResponse { entries })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_int_reads_leading_digits_as_javascript_does() {
        assert_eq!(parse_int("30"), Some(30));
        assert_eq!(parse_int("  14 days"), Some(14));
        assert_eq!(parse_int("7.5"), Some(7));
        assert_eq!(parse_int("-3"), Some(-3));
        assert_eq!(parse_int("\"30\""), None);
        assert_eq!(parse_int(""), None);
    }

    #[test]
    fn domains_drop_www_and_skip_malformed_urls() {
        let urls: Vec<String> = [
            "https://www.example.com/a",
            "not a url",
            "https://Docs.rs/x",
            "https://example.com/b",
        ]
        .map(str::to_owned)
        .into();
        assert_eq!(
            top_domains(&urls),
            [
                InboxDomainCount {
                    domain: "example.com".to_owned(),
                    count: 2
                },
                InboxDomainCount {
                    domain: "docs.rs".to_owned(),
                    count: 1
                },
            ]
        );
    }

    #[test]
    fn top_domains_preserves_first_seen_ties_handles_empty_and_matches_reference_at_scale() {
        assert!(top_domains(&[]).is_empty());

        // Ties spanning the top-10 cutoff must resolve in strict first-seen order.
        let mut urls: Vec<String> = vec![
            "".to_owned(),
            ":::bad:::".to_owned(),
            "mailto:user@example.com".to_owned(),
            "https://z-first.org/1".to_owned(),
            "https://a-second.org/1".to_owned(),
        ];
        for i in 0..1_500 {
            let bucket = i % 250;
            let prefix = if i % 2 == 0 { "www." } else { "" };
            urls.push(format!(
                "https://{prefix}Site-{bucket:03}.Example.com/p/{i}"
            ));
        }
        // Give 15 specific domains tied high counts in reverse alphabetical order to stress ties.
        for rank in (0..15).rev() {
            for copy in 0..20 {
                urls.push(format!("https://tie-{rank:02}.test/item/{copy}"));
            }
        }

        // Reference O(N*U) implementation matching the original logic.
        let mut ref_counts: Vec<(String, u32)> = Vec::new();
        for url in &urls {
            let Ok(parsed) = url::Url::parse(url) else {
                continue;
            };
            let raw = parsed.host_str().unwrap_or_default();
            let host = raw.strip_prefix("www.").unwrap_or(raw).to_owned();
            match ref_counts.iter_mut().find(|(seen, _)| *seen == host) {
                Some((_, n)) => *n += 1,
                None => ref_counts.push((host, 1)),
            }
        }
        ref_counts.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
        let expected: Vec<InboxDomainCount> = ref_counts
            .into_iter()
            .take(10)
            .map(|(domain, count)| InboxDomainCount { domain, count })
            .collect();

        let actual = top_domains(&urls);
        assert_eq!(actual, expected);
        assert_eq!(actual.len(), 10);
        // tie-14 was seen before tie-13, ..., tie-05.
        assert_eq!(actual[0].domain, "tie-14.test");
        assert_eq!(actual[9].domain, "tie-05.test");
    }
}
