//! The CalDAV pull applied for the desktop shell, which also needs the Memry events a remote delete
//! removed (`applyProviderDelete`'s `emitCalendarChanged({ entityType: 'calendar_event' })`), and
//! its push plan with what the plan dropped. Not exported: the phone keeps `caldav_apply_pull`
//! and `push_plan`.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::{CalendarCaldavObject, CalendarPushPlan};
use crate::api::calendar::VaultCalendar;
use crate::api::calendar_providers::CalendarFeedZones;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::ical::{IcalWindow, IcalZones};
use crate::domain::calendar_items::ics;
use crate::domain::calendar_items::providers::caldav;

impl VaultCalendar {
    /// A CalDAV pull applied: changed objects, removed hrefs, whether the listing was the whole
    /// window, the next cursor (`sync-token:…` / `ctag:…`).
    #[allow(clippy::too_many_arguments)]
    pub fn caldav_pull(
        &self,
        source_id: String,
        calendar_url: String,
        objects: Vec<CalendarCaldavObject>,
        removed: Vec<String>,
        full: bool,
        cursor: Option<String>,
        zones: CalendarFeedZones,
    ) -> Result<caldav::Applied, StorageError> {
        self.write(move |conn, device, now| {
            let local = zones.local.clone();
            let zone_id = local.identifier.clone();
            let ical_zones: IcalZones = zones.clone().into();
            let pull = caldav::Pull {
                objects: objects
                    .into_iter()
                    .map(|o| caldav::Object {
                        href: o.href,
                        etag: o.etag,
                        data: o.data,
                    })
                    .collect(),
                removed,
                full,
                cursor,
            };
            let window: IcalWindow = ics::window(now);
            caldav::apply_pull(
                conn,
                &source_id,
                &calendar_url,
                &pull,
                window,
                &ical_zones,
                &local,
                &zone_id,
                device,
                now,
            )
        })
    }

    /// [`Self::push_plan`] for the desktop CalDAV drain, which also logs how many overrides the
    /// plan dropped from a series' object because its master no longer has their occurrence.
    pub fn caldav_push_plan(
        &self,
        source_type: String,
        source_id: String,
        held: Vec<String>,
        zones: CalendarFeedZones,
        base: Option<CalendarCaldavObject>,
    ) -> Result<(CalendarPushPlan, usize), StorageError> {
        let dropped = Arc::new(AtomicUsize::new(0));
        let target = super::target(source_type, source_id);
        let plan = self.plan_push(target, held, zones, base, false, Arc::clone(&dropped))?;
        Ok((plan, dropped.load(Ordering::Relaxed)))
    }
}
