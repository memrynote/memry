use std::collections::BTreeMap;

/// The launch switches of one app run, read from the process environment once.
///
/// This is the only reader of the process environment for the whole app. Later steps overlay
/// values with [`LaunchEnv::set`] and read them with [`LaunchEnv::get`]; none of them calls
/// `std::env::var` for a launch switch.
#[derive(Debug, Clone, Default)]
pub struct LaunchEnv {
    pub vars: BTreeMap<String, String>,
}

impl LaunchEnv {
    /// Snapshot of the process environment. Entries that are not valid Unicode are skipped.
    pub fn from_process() -> Self {
        let vars = std::env::vars_os()
            .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
            .collect();
        Self { vars }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.vars.get(key).map(String::as_str)
    }

    pub fn set(&mut self, key: &str, value: &str) {
        self.vars.insert(key.to_owned(), value.to_owned());
    }
}

/// The switch that opens the e2e gate. Only the value `1` counts.
pub const E2E_VAR: &str = "MEMRY_E2E";

/// The run-time half of the two e2e guards. The compile-time half is the cargo feature `e2e`
/// of `memry-tauri`. A closed gate registers no driver plugin and answers every `e2e_*`
/// command with `e2e_disabled`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct E2eGate {
    open: bool,
}

impl E2eGate {
    pub fn from_env(env: &LaunchEnv) -> Self {
        Self {
            open: env.get(E2E_VAR) == Some("1"),
        }
    }

    pub fn is_open(self) -> bool {
        self.open
    }
}
