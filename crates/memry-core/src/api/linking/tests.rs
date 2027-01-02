use super::*;

fn pending() -> Pending {
    Pending {
        session_id: "s".into(),
        expires_at_s: 0,
        subkeys: LinkingSubkeys {
            encryption: Zeroizing::new(vec![0u8; 32]),
            mac: Zeroizing::new(vec![0u8; 32]),
            sas: Zeroizing::new(vec![0u8; 32]),
        },
        approval: Arc::default(),
        polls: VecDeque::new(),
    }
}

/// §3.4's budget, at its edge: the thirtieth request is inside it and the
/// thirty-first is not.
#[test]
fn the_thirty_first_poll_in_a_window_is_refused() {
    let mut pending = pending();
    let now = Instant::now();
    for _ in 0..POLL_BUDGET_REQUESTS {
        pending.charge_poll(now).expect("inside the budget");
    }
    assert!(matches!(
        pending.charge_poll(now),
        Err(LinkingError::PollBudgetExhausted { retry_in_ms })
            if retry_in_ms == POLL_BUDGET_WINDOW_MS
    ));
}

/// The window slides; it does not latch. A session that spent its budget
/// must be pollable again a minute later, because §3.4's 300 s window
/// outlives five of these.
#[test]
fn the_budget_window_slides() {
    let mut pending = pending();
    let start = Instant::now();
    for _ in 0..POLL_BUDGET_REQUESTS {
        pending.charge_poll(start).expect("inside the budget");
    }
    let later = start + std::time::Duration::from_millis(POLL_BUDGET_WINDOW_MS);
    assert_eq!(pending.charge_poll(later), Ok(()));
}

/// A rate limit and a dropped connection are the only two answers worth
/// polling through; §3.12's permanent refusals are not.
#[test]
fn only_a_rate_limit_or_a_transport_failure_keeps_the_session() {
    use crate::api::errors::TransportError;
    assert!(!is_terminal(&LinkingError::Api {
        source: ApiError::RateLimited {
            retry_after_s: Some(2),
            message: String::new()
        }
    }));
    assert!(!is_terminal(&LinkingError::Api {
        source: ApiError::Transport {
            source: TransportError::Offline
        }
    }));
    // §3.11.3, and §3.12's 404 and 410.
    assert!(is_terminal(&LinkingError::Api {
        source: ApiError::Status {
            status: 403,
            code: Some("LINKING_IP_MISMATCH".into()),
            message: String::new()
        }
    }));
    assert!(is_terminal(&LinkingError::ConfirmMacInvalid));
}
