//! A repeating event's occurrence writes (#7731): edit and delete in the scope the user picked,
//! each one call of the core's `VaultCalendar` ([`memry_core::domain::calendar_items::series_write`]
//! owns the semantics), and the zone tables every series read and write takes.

use std::collections::{HashMap, HashSet};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_series::SeriesZoneTables;
use memry_core::domain::calendar_items::projection::ProjectionItem;
use memry_core::domain::calendar_items::series_write::SeriesScope;
use serde::Deserialize;

use super::service::{CalendarError, CalendarService, CalendarUpdateEventInput, refused};
use super::views::CalendarEventView;
use super::zone::system_name;
use crate::calendar_providers::zones::zones_between;
use crate::session::OpenVault;

/// A series reads its wall clock from its first start; tables reach this far past the range,
/// for a move or a split ahead of it.
const AHEAD_MS: i64 = 800 * 86_400_000;

/// `CalendarSeriesScope`: "This event", "This and following events", "All events".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CalendarSeriesScope {
    This,
    Following,
    All,
}

impl From<CalendarSeriesScope> for SeriesScope {
    fn from(scope: CalendarSeriesScope) -> Self {
        match scope {
            CalendarSeriesScope::This => SeriesScope::This,
            CalendarSeriesScope::Following => SeriesScope::Following,
            CalendarSeriesScope::All => SeriesScope::All,
        }
    }
}

/// One occurrence of a series (`item.eventOccurrence.originalStartTime`) and how far a write
/// reaches.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CalendarOccurrenceInput {
    pub original_start_time: String,
    pub scope: CalendarSeriesScope,
    #[serde(default)]
    #[specta(optional)]
    pub tags: Option<Vec<String>>,
}

pub(super) fn now() -> i64 {
    i64::try_from(crate::telemetry::time::now_ms()).unwrap_or(i64::MAX)
}

/// The device's zone (as `device_name`) and each live series' zone, from 1970 to past `until_ms`.
pub(super) fn series_zones(
    calendar: &VaultCalendar,
    device_name: &str,
    until_ms: i64,
) -> Result<SeriesZoneTables, CalendarError> {
    let ids: HashSet<String> = calendar.series_timezones()?.into_iter().collect();
    let tables = zones_between(ids, 0, until_ms.max(now()) + AHEAD_MS);
    let mut named: HashMap<String, _> = tables
        .named
        .into_iter()
        .map(|zone| (zone.identifier.clone(), zone))
        .collect();
    let mut device = tables.local;
    device.identifier = device_name.to_owned();
    named.insert(device_name.to_owned(), device.clone());
    Ok(SeriesZoneTables { device, named })
}

/// Logs each series that hit an expansion bound, once per range.
pub(super) fn log_capped(items: &[ProjectionItem]) {
    let capped: HashSet<&str> = items
        .iter()
        .filter_map(|item| item.occurrence.as_ref())
        .filter(|occurrence| occurrence.capped)
        .map(|occurrence| occurrence.series_id.as_str())
        .collect();
    for series in capped {
        tracing::warn!(
            series,
            "a repeating event expanded to its bound; later occurrences are left out"
        );
    }
}

impl CalendarService {
    /// `UPDATE_OCCURRENCE`: the edit of one occurrence of the series `input.id`. Answers the
    /// row that now holds the occurrence.
    pub fn update_occurrence(
        &self,
        open: &OpenVault,
        input: CalendarUpdateEventInput,
        occurrence: CalendarOccurrenceInput,
    ) -> Result<CalendarEventView, CalendarError> {
        let (series_id, mut patch) = input.into_patch()?;
        patch.occurrence_tags = occurrence.tags;
        let calendar = self.calendar(open)?;
        let reach = [
            &patch.start_at,
            &Some(occurrence.original_start_time.clone()),
        ]
        .into_iter()
        .flatten()
        .filter_map(|text| memry_core::storage::repositories::instants::to_epoch_ms(text))
        .max()
        .unwrap_or_else(now);
        let zones = series_zones(&calendar, &system_name(), reach)?;
        let event = calendar
            .edit_occurrence(
                series_id,
                occurrence.original_start_time,
                occurrence.scope.into(),
                patch,
                zones,
            )
            .map_err(refused)?;
        Ok(event.into())
    }

    /// `DELETE_OCCURRENCE`: one occurrence of the series `series_id`, in `occurrence.scope`.
    pub fn delete_occurrence(
        &self,
        open: &OpenVault,
        series_id: String,
        occurrence: CalendarOccurrenceInput,
    ) -> Result<(), CalendarError> {
        let calendar = self.calendar(open)?;
        let reach = memry_core::storage::repositories::instants::to_epoch_ms(
            &occurrence.original_start_time,
        )
        .unwrap_or_else(now);
        let zones = series_zones(&calendar, &system_name(), reach)?;
        calendar
            .delete_occurrence(
                series_id,
                occurrence.original_start_time,
                occurrence.scope.into(),
                zones,
            )
            .map_err(refused)
    }
}
