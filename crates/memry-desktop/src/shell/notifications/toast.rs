//! Windows toasts through WinRT. Each toast carries its notification id as tag and the launch's
//! name as group, so `ToastNotificationHistory` can take it off the screen and out of Action Center
//! when its reminder is handled or shown again (Electron's `notification.close()`,
//! `apps/desktop/src/main/lib/reminders.ts:283`). The notification plugin posts through
//! `notify-rust`, which sets neither and so could not withdraw a toast it had shown.

use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::core::{HSTRING, IInspectable, Result, h};

/// The app user model id of Windows PowerShell, which every Windows registers. A binary run from
/// cargo's target directory is not installed, so its toasts go out under this id, as the
/// notification plugin does.
pub const POWERSHELL_APP_ID: &str =
    "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// Where toasts go: the app user model id they show under, and the group that names this launch's
/// toasts. Action Center keeps an earlier launch's toasts, and withdrawing this launch's toast
/// with the same id must not remove one of them.
#[derive(Debug)]
pub struct ToastTarget {
    pub app_id: String,
    pub group: String,
}

/// Shows toast `id`. `on_click` runs on a WinRT thread when the user clicks the toast. Fails when
/// Windows refuses it.
pub fn show(
    target: &ToastTarget,
    id: i32,
    title: &str,
    body: &str,
    silent: bool,
    on_click: impl Fn() + Send + 'static,
) -> Result<()> {
    let toast = build(target, id, title, body, silent)?;
    toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
        move |_, _| {
            on_click();
            Ok(())
        },
    ))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&target.app_id))?
        .Show(&toast)
}

/// Takes the toasts `ids` off the screen and out of Action Center. A toast the user already
/// cleared is not an error. Tries every id and returns the last failure.
pub fn remove(target: &ToastTarget, ids: &[i32]) -> Result<()> {
    let history = ToastNotificationManager::History()?;
    let group = HSTRING::from(&target.group);
    let app_id = HSTRING::from(&target.app_id);
    let mut failure = None;
    for id in ids {
        if let Err(error) = history.RemoveGroupedTagWithId(&tag(*id), &group, &app_id) {
            failure = Some(error);
        }
    }
    failure.map_or(Ok(()), Err)
}

fn tag(id: i32) -> HSTRING {
    HSTRING::from(id.to_string())
}

/// The `ToastGeneric` content `notify-rust` builds: the title, then the body. Text goes in as text
/// nodes, so markup in a reminder's title stays text.
fn build(
    target: &ToastTarget,
    id: i32,
    title: &str,
    body: &str,
    silent: bool,
) -> Result<ToastNotification> {
    let document = XmlDocument::new()?;
    let toast = document.CreateElement(h!("toast"))?;
    let visual = document.CreateElement(h!("visual"))?;
    let binding = document.CreateElement(h!("binding"))?;
    binding.SetAttribute(h!("template"), h!("ToastGeneric"))?;
    for line in [title, body] {
        let text = document.CreateElement(h!("text"))?;
        text.SetInnerText(&HSTRING::from(line))?;
        binding.AppendChild(&text)?;
    }
    visual.AppendChild(&binding)?;
    toast.AppendChild(&visual)?;
    if silent {
        let audio = document.CreateElement(h!("audio"))?;
        audio.SetAttribute(h!("silent"), h!("true"))?;
        toast.AppendChild(&audio)?;
    }
    document.AppendChild(&toast)?;
    let notification = ToastNotification::CreateToastNotification(&document)?;
    notification.SetTag(&tag(id))?;
    notification.SetGroup(&HSTRING::from(&target.group))?;
    Ok(notification)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A group of its own, cleared from Action Center when the test ends.
    struct Scratch(ToastTarget);

    impl Scratch {
        fn new(name: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |since| since.as_nanos());
            Self(ToastTarget {
                app_id: POWERSHELL_APP_ID.to_owned(),
                group: format!("memry-test-{name}-{nanos}"),
            })
        }

        /// The ids of this group's toasts in Action Center, sorted.
        fn delivered(&self) -> Vec<i32> {
            let history = ToastNotificationManager::History().unwrap();
            let toasts = history
                .GetHistoryWithId(&HSTRING::from(&self.0.app_id))
                .unwrap();
            let mut ids: Vec<i32> = toasts
                .into_iter()
                .filter(|toast| toast.Group().unwrap() == self.0.group)
                .map(|toast| toast.Tag().unwrap().to_string().parse().unwrap())
                .collect();
            ids.sort_unstable();
            ids
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            if let Ok(history) = ToastNotificationManager::History() {
                let _ = history.RemoveGroupWithId(
                    &HSTRING::from(&self.0.group),
                    &HSTRING::from(&self.0.app_id),
                );
            }
        }
    }

    #[test]
    fn a_withdrawn_toast_leaves_action_center_and_the_others_stay() {
        let scratch = Scratch::new("withdraw");
        show(&scratch.0, 1, "Standup", "in 5 minutes", true, || {}).unwrap();
        show(&scratch.0, 2, "Review", "in 10 minutes", true, || {}).unwrap();
        assert_eq!(scratch.delivered(), [1, 2]);

        remove(&scratch.0, &[1]).unwrap();
        assert_eq!(scratch.delivered(), [2]);

        remove(&scratch.0, &[2, 1]).unwrap();
        assert_eq!(scratch.delivered(), [] as [i32; 0]);
    }

    #[test]
    fn another_launchs_toast_with_the_same_id_is_left_alone() {
        let earlier = Scratch::new("earlier");
        let current = Scratch::new("current");
        show(&earlier.0, 1, "Earlier", "launch", true, || {}).unwrap();
        show(&current.0, 1, "Current", "launch", true, || {}).unwrap();

        remove(&current.0, &[1]).unwrap();
        assert_eq!(current.delivered(), [] as [i32; 0]);
        assert_eq!(earlier.delivered(), [1]);
    }

    #[test]
    fn the_toast_shows_title_and_body_as_text_and_is_silent_only_when_asked() {
        let scratch = Scratch::new("content");
        let xml = |silent| {
            build(&scratch.0, 3, "Rent < 5 & bills", "<due today", silent)
                .unwrap()
                .Content()
                .unwrap()
                .GetXml()
                .unwrap()
                .to_string()
        };
        assert_eq!(
            xml(true),
            "<toast><visual><binding template=\"ToastGeneric\"><text>Rent &lt; 5 &amp; bills</text><text>&lt;due today</text></binding></visual><audio silent=\"true\"/></toast>"
        );
        assert_eq!(
            xml(false),
            "<toast><visual><binding template=\"ToastGeneric\"><text>Rent &lt; 5 &amp; bills</text><text>&lt;due today</text></binding></visual></toast>"
        );
    }
}
