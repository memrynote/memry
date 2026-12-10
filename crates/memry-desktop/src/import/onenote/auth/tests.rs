//! The token answer, the consent URL and the keychain account names.

use super::*;

#[test]
fn the_token_answer_follows_the_schema() {
    let full = br#"{"access_token":"a","refresh_token":"r","expires_in":3599.0}"#;
    let answer = TokenAnswer::parse(full).unwrap();
    assert_eq!(answer.access.as_str(), "a");
    assert_eq!(answer.refresh.as_deref().map(String::as_str), Some("r"));
    assert_eq!(answer.expires_in, Some(3599));
    let bare = TokenAnswer::parse(br#"{"access_token":"a"}"#).unwrap();
    assert!(bare.refresh.is_none() && bare.expires_in.is_none());
    for bad in [
        &br#"{"access_token":""}"#[..],
        br#"{"access_token":"a","refresh_token":""}"#,
        br#"{"access_token":"a","refresh_token":null}"#,
        br#"{"access_token":"a","expires_in":0}"#,
        br#"{"access_token":"a","expires_in":1.5}"#,
        b"not json",
    ] {
        assert!(
            TokenAnswer::parse(bad).is_none(),
            "{}",
            String::from_utf8_lossy(bad)
        );
    }
}

#[test]
fn the_authorize_url_carries_every_electron_parameter() {
    let url = Url::parse(&authorize_url("cid", "http://localhost:5000", "st", "ch")).unwrap();
    assert_eq!(url.as_str().split('?').next(), Some(AUTHORIZE_URL));
    let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    let want = [
        ("client_id", "cid"),
        ("response_type", "code"),
        ("response_mode", "query"),
        ("redirect_uri", "http://localhost:5000"),
        ("scope", "offline_access user.read notes.read"),
        ("state", "st"),
        ("code_challenge", "ch"),
        ("code_challenge_method", "S256"),
    ];
    let want: Vec<(String, String)> = want
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    assert_eq!(pairs, want);
}

#[test]
fn the_account_key_is_electrons() {
    assert_eq!(
        OneNoteAuth::account_key(None, "refresh-token"),
        "refresh-token-__memry_onenote__"
    );
    assert_eq!(
        OneNoteAuth::account_key(Some("b"), "profile"),
        "profile-__memry_onenote__-b"
    );
    assert_eq!(
        OneNoteAuth::account_key(Some(""), "profile"),
        "profile-__memry_onenote__"
    );
}
