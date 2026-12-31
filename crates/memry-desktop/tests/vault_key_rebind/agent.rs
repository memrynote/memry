use super::*;
use memry_desktop::agent::store::{NewConversation, NewMessage};

/// Opens the agent store on the open vault as the app does, asking for recovery through the
/// account (`agent/bootstrap.ts:82-93`): using the live key owner.
async fn open_agent_store_asking(s: &Signed) -> Arc<AgentStore> {
    let (keys, vault, account) = (
        s.account.at_rest_keys(),
        s.open.vault.clone(),
        s.account.clone(),
    );
    let vault_id = s.open.vault_id.clone();
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        AgentStore::open(
            StoreParts {
                vault,
                vault_id,
                keys,
                device_id: "device-a".to_owned(),
                gate: EntitlementGate::new(watch::Sender::new(false).subscribe()),
                keychain_recovered: broadcast::Sender::new(4).subscribe(),
                vault_recovery: Arc::new(move |error| {
                    account.raise_vault_recovery_needed(error);
                }),
            },
            &runtime,
        )
    })
    .await
    .unwrap()
}

/// Agent Chat can be the only part of a session that reads the vault key: a key the account does
/// not confirm asks for recovery once, and the vault keeps its verifier and records.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_store_asks_for_recovery_for_a_key_the_vault_refuses() {
    let (s, heard) = holding_a_key_not_the_accounts(MASTER).await;
    wire(&s);

    assert!(
        !open_agent_store_asking(&s).await.history_persisted(),
        "history stays in memory"
    );

    untouched(&s, MASTER, &heard);
}

/// No master key while the account's credentials remain: the phrase restores it, so the agent
/// store asks for recovery once (`crypto/vault-key-state.ts:87-93`) and mints nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_store_asks_for_recovery_for_a_missing_master_key() {
    let s = signed_in();
    bound_to(&s, MASTER).await;
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let heard = listen(&s);

    assert!(
        !open_agent_store_asking(&s).await.history_persisted(),
        "history stays in memory"
    );

    assert_eq!(
        *heard.lock().unwrap(),
        [VaultRecoveryReason::MasterKeyMissing]
    );
    assert!(!s.keychain.has(SecureStoreKey::MasterKey), "no key minted");
    assert_eq!(stored_verifier(&s), vault_verifier(MASTER, &s));
    assert_eq!(count(&s.open, "outbox"), 3);
}

/// A keychain that does not answer this run is no recovery case.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_store_asks_nothing_for_an_unreadable_keychain() {
    let s = signed_in();
    bound_to(&s, MASTER).await;
    s.keychain.master_unreadable.store(true, Ordering::SeqCst);
    let heard = listen(&s);

    assert!(
        !open_agent_store_asking(&s).await.history_persisted(),
        "history stays in memory"
    );

    assert!(heard.lock().unwrap().is_empty());
    assert_eq!(stored_verifier(&s), vault_verifier(MASTER, &s));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_account_key_after_reset_leaves_the_old_vault_history_on_disk() {
    assert_history_preserved("u", 1).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn another_accounts_confirmed_key_cannot_replace_the_vault_owners_history() {
    assert_history_preserved("previous-account", 0).await;
}

async fn assert_history_preserved(owner: &str, signed_in_reset_at: u64) {
    let s = signed_in();
    s.open
        .vault
        .set_account_binding(&json!({"userId":owner,"mode":"sync"}).to_string())
        .unwrap();
    bound_to_the_local_key(&s).await;
    s.keychain
        .set(SecureStoreKey::MasterKey, LOCAL.to_vec())
        .unwrap();
    let old = open_agent_store_asking(&s).await;
    let conversation = old
        .records()
        .create_conversation(&NewConversation {
            vault_id: &s.open.vault_id,
            title: "Local planning",
            backend: "claude_cli",
            backend_model: None,
        })
        .unwrap();
    old.records()
        .append_message(&NewMessage {
            id: None,
            conversation_id: &conversation.id,
            role: "user",
            content: &json!({"role":"user","data":{"text":"Keep this draft"}}),
            attachments: &json!([]),
            tool_call_id: None,
            status: "completed",
        })
        .unwrap();
    drop(old);
    let queued = count(&s.open, "outbox");
    s.keychain
        .set(SecureStoreKey::MasterKey, MASTER.to_vec())
        .unwrap();
    set_sync(
        &s,
        json!({"email":"a@b.c","deviceId":"server-device","recoveryPhraseConfirmed":true,
        "accountKeyConfirmed":true,"accountKeyVerifier":verifier(MASTER)}),
    );
    s.script.answer(
        200,
        json!({"owner":"u","resetAt":signed_in_reset_at,"vaults":[{"vaultUuid":"fresh"}]}),
    );
    let heard = listen(&s);
    wire(&s);

    let reopened = open_agent_store_asking(&s).await;

    assert_eq!(count(&s.open, "agent_conversations"), 1);
    assert_eq!(count(&s.open, "agent_messages"), 1);
    assert_eq!(count(&s.open, "outbox"), queued);
    assert_eq!(stored_verifier(&s), vault_verifier(LOCAL, &s));
    assert!(!reopened.history_persisted());
    assert!(
        heard.lock().unwrap().is_empty(),
        "the new phrase cannot unlock this copy"
    );
}
