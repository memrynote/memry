use std::time::{Duration, SystemTime, UNIX_EPOCH};

use memry_desktop::account::session_events::{self, AccountEvent};
use memry_desktop::sync::signals::AuthSignal;
use serde_json::json;
use tokio::sync::{broadcast, mpsc};

use crate::account_teardown::{Signed, signed_in};

const ID: &str = "2b2ad7c7-c177-4c89-bae7-8d01ec853224";
const STATUS_PATH: &str = "/auth/linking/session/";

async fn issue(s: &Signed, ttl: u64) {
    let expires_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + ttl;
    s.script.answer(
        200,
        json!({"sessionId": ID, "expiresAt": expires_at, "linkingSecret": "unused-by-issuer"}),
    );
    s.account.generate_linking_qr().await.unwrap();
}

fn listen(
    s: &Signed,
) -> (
    broadcast::Sender<AuthSignal>,
    mpsc::UnboundedReceiver<AccountEvent>,
) {
    let (tx, events) = mpsc::unbounded_channel();
    let (socket, signals) = broadcast::channel(4);
    session_events::listen(
        &tokio::runtime::Handle::current(),
        s.account.clone(),
        s.session.clone(),
        signals,
        move |event| {
            let _ = tx.send(event);
        },
    );
    (socket, events)
}

fn scan_frame() -> AuthSignal {
    AuthSignal::LinkingRequest {
        session_id: ID.into(),
        new_device_name: "Phone".into(),
        new_device_platform: "mobile".into(),
    }
}

#[tokio::test(start_paused = true)]
async fn qr_issuer_receives_approval_prompt_without_a_socket() {
    for scanned in [
        json!({"sessionId": ID, "status": "scanned"}),
        json!({"sessionId": ID, "status": "scanned", "newDeviceName": null, "newDevicePlatform": null}),
        json!({"sessionId": ID, "status": "scanned", "newDeviceName": "Phone", "newDevicePlatform": "mobile"}),
    ] {
        let s = signed_in();
        let (socket, mut events) = listen(&s);
        issue(&s, 60).await;
        s.script
            .answer(200, json!({"sessionId": ID, "status": "pending"}));
        let labelled = scanned["newDeviceName"].is_string();
        s.script.answer(200, scanned);

        let event = tokio::time::timeout(Duration::from_secs(30), events.recv())
            .await
            .expect("no approval request reached the account listener")
            .unwrap();
        let (name, platform) = if labelled {
            ("Phone", "mobile")
        } else {
            ("", "")
        };
        assert_eq!(
            event,
            AccountEvent::LinkingRequest {
                session_id: ID.into(),
                new_device_name: name.into(),
                new_device_platform: platform.into(),
            }
        );

        socket.send(scan_frame()).unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(
            events.try_recv().is_err(),
            "socket must not repeat the HTTP announcement"
        );

        s.script.answer(
            410,
            json!({"error": {"code": "LINKING_SESSION_EXPIRED", "message": "expired"}}),
        );
        assert!(s.account.approve_linking(ID, None, None).await.is_err());
        socket.send(scan_frame()).unwrap();
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert!(
            events.try_recv().is_err(),
            "refusal must not reopen the prompt"
        );
        assert!(s.account.approve_linking(ID, None, None).await.is_err());
        assert_eq!(s.script.count(STATUS_PATH), 3);
    }
}

#[tokio::test(start_paused = true)]
async fn qr_issuer_drops_in_flight_poll_after_socket_announces() {
    let s = signed_in();
    let (socket, mut events) = listen(&s);
    issue(&s, 60).await;
    let poll = s.script.held_answer(
        200,
        json!({"sessionId": ID, "status": "scanned", "newDeviceName": "Phone", "newDevicePlatform": "mobile"}),
    );
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(s.script.count(STATUS_PATH), 1, "the HTTP read is in flight");

    socket.send(scan_frame()).unwrap();
    let event = tokio::time::timeout(Duration::from_secs(5), events.recv())
        .await
        .expect("socket announcement reaches listener")
        .unwrap();
    assert_eq!(
        event,
        AccountEvent::LinkingRequest {
            session_id: ID.into(),
            new_device_name: "Phone".into(),
            new_device_platform: "mobile".into(),
        }
    );

    poll.notify_one();
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert!(
        events.try_recv().is_err(),
        "in-flight HTTP poll must not repeat the socket announcement"
    );
    assert_eq!(s.script.count(STATUS_PATH), 1);
}

#[tokio::test(start_paused = true)]
async fn qr_issuer_ignores_a_scan_after_cancel_or_expiry() {
    for cancel in [false, true] {
        let s = signed_in();
        let (socket, mut events) = listen(&s);
        issue(&s, 5).await;
        let response = s
            .script
            .held_answer(200, json!({"sessionId": ID, "status": "scanned"}));
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert_eq!(s.script.count(STATUS_PATH), 1, "the HTTP read is in flight");
        if cancel {
            s.account.cancel_linking_qr(ID).await;
        } else {
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        response.notify_one();
        socket.send(scan_frame()).unwrap();
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert!(events.try_recv().is_err());
        assert!(s.account.linking_sas(ID).await.is_err());
        assert_eq!(s.script.count(STATUS_PATH), 1);
    }
}
