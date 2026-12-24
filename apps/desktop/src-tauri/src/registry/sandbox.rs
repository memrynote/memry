//! The sandbox vault command.

macro_rules! sandbox {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::sandbox::vault_prepare_sandbox,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [] $($chain)*)
    };
}
