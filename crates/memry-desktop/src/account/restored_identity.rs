//! A keychain session whose `memry-config.json` lost `sync.deviceId` and `sync.email` (a profile
//! reset that kept the keychain, #3536 B96). The session stays signed in, as for an install from
//! before the `sync` key (`an_install_without_a_marker_restores_whatever_its_config_holds`), and
//! takes its identity back: the device id from the access token's `device_id` claim, the server
//! id Electron stores at registration, and the address from `GET /auth/billing` once the server
//! answers. Departure: Electron signs out here and asks for the email code.

use serde_json::Value;

use super::AccountService;

impl AccountService {
    /// Writes the access token's device id into a missing `sync.deviceId`, during the signed-in
    /// term only: a sign-out that empties `sync` meanwhile wins.
    pub(super) fn restore_device_id(&self) {
        let Some(term) = self.signed_in_epoch() else {
            return;
        };
        if self.sync_fields().1.is_some() {
            return;
        }
        let device_id = match self.session.registered_device_id() {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(
                    scope = "Account",
                    "signed in with no device id in the config or the access token: {error}"
                );
                return;
            }
        };
        self.restore_sync_text(term, "deviceId", device_id);
    }

    /// Fetches the account's address into a missing `sync.email`. Offline or an answer without
    /// one leaves it unknown until the next call.
    pub(super) async fn restore_email(&self) {
        let Some(term) = self.signed_in_epoch() else {
            return;
        };
        if self.sync_fields().0.is_some() {
            return;
        }
        match self.session.billing_snapshot().await {
            Ok(snapshot) => match snapshot.email.filter(|email| !email.is_empty()) {
                Some(email) => self.restore_sync_text(term, "email", email),
                None => tracing::warn!(scope = "Account", "the account answered no email"),
            },
            Err(error) => {
                tracing::warn!(
                    scope = "Account",
                    "the account email was not fetched: {error}"
                )
            }
        }
    }

    /// Sets `sync.<key>` unless a sign-in wrote it first; decided inside the config write.
    fn restore_sync_text(&self, term: u64, key: &str, value: String) {
        let written = self.epoch.write_if(term, || {
            self.write_sync(|sync| {
                if !sync.get(key).is_some_and(Value::is_string) {
                    sync.insert(key.into(), Value::from(value));
                }
            })
        });
        match written {
            Some(Ok(())) => tracing::info!(scope = "Account", key, "restored into the config"),
            Some(Err(error)) => {
                tracing::warn!(
                    scope = "Account",
                    key,
                    "not restored into the config: {error}"
                )
            }
            None => tracing::info!(scope = "Account", key, "not restored: signed out meanwhile"),
        }
    }
}
