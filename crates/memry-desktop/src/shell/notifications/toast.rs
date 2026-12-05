//! Windows toasts through WinRT. Each toast carries its key (a reminder's id) as tag and
//! `memry-reminders` as group, as Electron's reminder notifications do (`id` and `groupId`,
//! `apps/desktop/src/main/lib/reminders.ts:347-348`), so `ToastNotificationHistory` can take it off
//! the screen and out of Action Center when its reminder is handled (Electron's
//! `notification.close()`, `reminders.ts:283`), and a toast shown again under its key, also after a
//! restart, replaces the earlier one. The notification plugin posts through `notify-rust`, which
//! sets neither and so could not withdraw a toast it had shown.

use sha2::{Digest, Sha256};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::core::{HSTRING, IInspectable, Result, h};

/// The app user model id of Windows PowerShell, which every Windows registers. A binary run from
/// cargo's target directory is not installed, so its toasts go out under this id, as the
/// notification plugin does.
pub const POWERSHELL_APP_ID: &str =
    "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// Electron's `groupId` for reminder notifications. Every toast of the app goes in it; keys tell
/// them apart.
pub const GROUP: &str = "memry-reminders";

/// Windows refuses a longer tag.
const MAX_TAG_UNITS: usize = 64;

/// Where toasts go: the app user model id they show under, and their group.
#[derive(Debug)]
pub struct ToastTarget {
    pub app_id: String,
    pub group: String,
}

/// Shows a toast under `key`, replacing the toast already shown under it. `on_click` runs on a
/// WinRT thread when the user clicks the toast. Fails when Windows refuses it.
pub fn show(
    target: &ToastTarget,
    key: &str,
    title: &str,
    body: &str,
    silent: bool,
    on_click: impl Fn() + Send + 'static,
) -> Result<()> {
    let toast = build(target, key, title, body, silent)?;
    toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
        move |_, _| {
            on_click();
            Ok(())
        },
    ))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&target.app_id))?
        .Show(&toast)
}

/// Takes the toast shown under `key` off the screen and out of Action Center. A toast the user
/// already cleared is not an error.
pub fn remove(target: &ToastTarget, key: &str) -> Result<()> {
    ToastNotificationManager::History()?.RemoveGroupedTagWithId(
        &tag(key),
        &HSTRING::from(&target.group),
        &HSTRING::from(&target.app_id),
    )
}

/// The key, or the SHA-256 of a key Windows would refuse as a tag. Stable across launches, so a
/// restart still finds the toast.
fn tag(key: &str) -> HSTRING {
    if key.encode_utf16().count() <= MAX_TAG_UNITS {
        return HSTRING::from(key);
    }
    let digest = Sha256::digest(key.as_bytes());
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    HSTRING::from(format!("sha256-{}", &hex[..32]))
}

/// The `ToastGeneric` content `notify-rust` builds: the title, then the body. Text goes in as text
/// nodes, so markup in a reminder's title stays text.
fn build(
    target: &ToastTarget,
    key: &str,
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
    notification.SetTag(&tag(key))?;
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

        /// This group's toasts in Action Center as (tag, title), sorted.
        fn delivered(&self) -> Vec<(String, String)> {
            let history = ToastNotificationManager::History().unwrap();
            let toasts = history
                .GetHistoryWithId(&HSTRING::from(&self.0.app_id))
                .unwrap();
            let mut shown: Vec<(String, String)> = toasts
                .into_iter()
                .filter(|toast| toast.Group().unwrap() == self.0.group)
                .map(|toast| {
                    let title = toast
                        .Content()
                        .unwrap()
                        .GetElementsByTagName(h!("text"))
                        .unwrap()
                        .Item(0)
                        .unwrap()
                        .InnerText()
                        .unwrap();
                    (toast.Tag().unwrap().to_string(), title.to_string())
                })
                .collect();
            shown.sort_unstable();
            shown
        }

        /// The history once it reads `expected`, or as it reads after 500 tries 10 ms apart.
        /// Windows records a show or a removal in the history a moment after the call returns
        /// (1 run in 20 read the earlier state on the VM).
        fn settled(&self, expected: &[(&str, &str)]) -> Vec<(String, String)> {
            let mut shown = self.delivered();
            for _ in 0..500 {
                if shown
                    .iter()
                    .map(|(t, s)| (t.as_str(), s.as_str()))
                    .eq(expected.iter().copied())
                {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
                shown = self.delivered();
            }
            shown
        }
    }

    fn owned(shown: &[(&str, &str)]) -> Vec<(String, String)> {
        shown
            .iter()
            .map(|(tag, title)| ((*tag).to_owned(), (*title).to_owned()))
            .collect()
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
        show(&scratch.0, "r1", "Standup", "in 5 minutes", true, || {}).unwrap();
        show(&scratch.0, "r2", "Review", "in 10 minutes", true, || {}).unwrap();
        let both = [("r1", "Standup"), ("r2", "Review")];
        assert_eq!(scratch.settled(&both), owned(&both));

        remove(&scratch.0, "r1").unwrap();
        assert_eq!(scratch.settled(&both[1..]), owned(&both[1..]));

        remove(&scratch.0, "r2").unwrap();
        remove(&scratch.0, "r1").unwrap();
        assert_eq!(scratch.settled(&[]), owned(&[]));
    }

    /// A launch shows its toasts with nothing remembered from the launch before, so a reminder that
    /// fires again after a restart is shown without a withdraw first.
    #[test]
    fn a_reminder_shown_again_after_a_restart_replaces_its_earlier_toast() {
        let scratch = Scratch::new("refire");
        show(&scratch.0, "r1", "Standup", "first", true, || {}).unwrap();
        show(&scratch.0, "r2", "Review", "first", true, || {}).unwrap();
        show(&scratch.0, "r1", "Standup again", "second", true, || {}).unwrap();
        let expected = [("r1", "Standup again"), ("r2", "Review")];
        assert_eq!(scratch.settled(&expected), owned(&expected));
    }

    #[test]
    fn a_key_too_long_for_a_tag_still_shows_and_withdraws() {
        let scratch = Scratch::new("long");
        let key = "k".repeat(200);
        show(&scratch.0, &key, "Long", "key", true, || {}).unwrap();
        show(&scratch.0, &key, "Long again", "key", true, || {}).unwrap();
        let tag = tag(&key).to_string();
        assert!(tag.encode_utf16().count() <= MAX_TAG_UNITS);
        let expected = [(tag.as_str(), "Long again")];
        assert_eq!(scratch.settled(&expected), owned(&expected));

        remove(&scratch.0, &key).unwrap();
        assert_eq!(scratch.settled(&[]), owned(&[]));
    }

    #[test]
    fn the_toast_shows_title_and_body_as_text_and_is_silent_only_when_asked() {
        let scratch = Scratch::new("content");
        let xml = |silent| {
            build(&scratch.0, "r3", "Rent < 5 & bills", "<due today", silent)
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
