//! The e2e switches that point a client at a spec's fake server (`MEMRY_TEST_READWISE_ORIGIN`,
//! `MEMRY_TEST_GOOGLE_ORIGIN`; HOOKS.md).

use memry_desktop::launch_env::LaunchEnv;
use url::Url;

/// The origin the launch switch `var` names, read only by an e2e build under an open e2e gate.
/// `None` everywhere else, so the client talks to its real service. A release build has no such
/// switch.
pub fn read(env: &LaunchEnv, var: &str) -> Option<Url> {
    #[cfg(feature = "e2e")]
    if memry_desktop::e2e::E2eGate::from_env(env).is_open()
        && let Some(origin) = env.get(var)
    {
        match Url::parse(origin) {
            Ok(url) => return Some(url),
            Err(error) => {
                tracing::error!(scope = "E2e", %error, "{var} is not a URL");
            }
        }
    }
    #[cfg(not(feature = "e2e"))]
    let _ = (env, var);
    None
}
