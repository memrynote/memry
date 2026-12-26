//! Billing and the plan verdict (Step 20, #3537), ported from Electron's `main/billing/`.

pub mod checkout_page;
pub mod dto;
pub mod entitlement;
pub mod service;

pub use checkout_page::CheckoutPage;
pub use service::{BillingService, OnBillingStatusChanged, OpenFailed, UrlOpener};
