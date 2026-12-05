//! `bplist.test.ts` and `decrypt-note.test.ts`, with `locked-note-fixture.ts`'s writers.

use aes::cipher::{Array, BlockCipherEncrypt, KeyInit};
use aes::{Aes128, Aes256};
use aes_gcm::AesGcm;
use aes_gcm::aead::AeadInOut;
use aes_gcm::aead::consts::{U16, U32};
use base64::Engine;
use sha2::Sha256;

use super::plist::{P, build};
use crate::import::apple_notes::bplist::{
    Plist, PlistError, parse_binary_plist, parse_keyed_archive_root,
};
use crate::import::apple_notes::decrypt::{
    LegacyCrypto, Locked, MAX_TOTAL_ROUNDS, NoteDecryptor, aes_key_unwrap,
};

/// `aesKeyWrap` (RFC 3394 §2.2.1).
fn aes_key_wrap(kek: &[u8], key: &[u8]) -> Vec<u8> {
    fn wrap<C: BlockCipherEncrypt<BlockSize = U16>>(cipher: &C, key: &[u8]) -> Vec<u8> {
        let n = key.len() / 8;
        let mut a = [0xa6u8; 8];
        let mut r = key.to_vec();
        for j in 0..=5u64 {
            for i in 1..=n {
                let mut block = Array::<u8, U16>::default();
                block[..8].copy_from_slice(&a);
                block[8..].copy_from_slice(&r[8 * (i - 1)..8 * i]);
                cipher.encrypt_block(&mut block);
                let t = (n as u64) * j + i as u64;
                a = (u64::from_be_bytes(block[..8].try_into().unwrap()) ^ t).to_be_bytes();
                r[8 * (i - 1)..8 * i].copy_from_slice(&block[8..]);
            }
        }
        [a.to_vec(), r].concat()
    }
    match kek.len() {
        16 => wrap(&Aes128::new_from_slice(kek).unwrap(), key),
        _ => wrap(&Aes256::new_from_slice(kek).unwrap(), key),
    }
}

fn kek(password: &str, salt: &[u8], len: usize) -> Vec<u8> {
    let mut kek = vec![0; len];
    pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, 1000, &mut kek);
    kek
}

/// `lockNote`: the legacy layout.
fn lock_note(password: &str, body: &[u8]) -> (LegacyCrypto, Vec<u8>) {
    let (salt, key, iv) = ([1u8; 16], [2u8; 16], [3u8; 16]);
    let mut data = body.to_vec();
    let tag = AesGcm::<Aes128, U16>::new_from_slice(&key)
        .unwrap()
        .encrypt_inout_detached(
            (&iv[..]).try_into().unwrap(),
            &[],
            data.as_mut_slice().into(),
        )
        .unwrap();
    let legacy = LegacyCrypto {
        salt: salt.to_vec(),
        iterations: 1000.0,
        wrapped_key: aes_key_wrap(&kek(password, &salt, 16), &key),
        iv: iv.to_vec(),
        tag: tag.to_vec(),
    };
    (legacy, data)
}

/// `lockNoteEnvelope`: the cipher-version-2 archive.
fn lock_note_envelope(password: &str, body: &[u8], tamper: bool) -> Vec<u8> {
    let (salt, key, iv) = ([7u8; 32], [9u8; 32], [5u8; 32]);
    let metadata = build(&P::Dict(vec![
        ("cipherVersion", P::Int(2)),
        ("objectIdentifier", P::Str("FIXTURE-ID")),
    ]));
    let mut ciphertext = body.to_vec();
    let tag = AesGcm::<Aes256, U32>::new_from_slice(&key)
        .unwrap()
        .encrypt_inout_detached(
            (&iv[..]).try_into().unwrap(),
            &metadata,
            ciphertext.as_mut_slice().into(),
        )
        .unwrap();
    if tamper {
        ciphertext[0] ^= 0xff;
    }
    let encrypted = [ciphertext, iv.to_vec(), tag.to_vec()].concat();
    let passphrase = build(&P::Dict(vec![
        ("passphraseSalt", P::Data(salt.to_vec())),
        ("passphraseIterationCount", P::Int(1000)),
    ]));
    build(&P::Dict(vec![
        ("$archiver", P::Str("NSKeyedArchiver")),
        ("$version", P::Int(100_000)),
        ("$top", P::Dict(vec![("root", P::Uid(1))])),
        (
            "$objects",
            P::Array(vec![
                P::Str("$null"),
                P::Dict(vec![
                    ("metadata", P::Uid(2)),
                    ("unauthenticatedMetadata", P::Uid(3)),
                    ("wrappedEncryptionKey", P::Uid(4)),
                    ("encryptedData", P::Uid(5)),
                ]),
                P::Data(metadata),
                P::Data(passphrase),
                P::Data(aes_key_wrap(&kek(password, &salt, 32), &key)),
                P::Data(encrypted),
            ]),
        ),
    ]))
}

#[test]
fn unwraps_the_rfc_3394_test_vector_and_refuses_a_wrong_kek() {
    // 'matches the RFC 3394 128-bit test vector', 'rejects a wrong key-encrypting key',
    // 'rejects malformed input'
    let kek = hex::decode("000102030405060708090A0B0C0D0E0F").unwrap();
    let wrapped = hex::decode("1FA68B0A8112B447AEF34BD8FB5A7B829D3E862371D2CFE5").unwrap();
    let key = aes_key_unwrap(&kek, &wrapped).unwrap();
    assert_eq!(hex::encode_upper(&*key), "00112233445566778899AABBCCDDEEFF");
    assert_eq!(aes_key_wrap(&kek, &key), wrapped);
    assert!(aes_key_unwrap(&[0; 16], &wrapped).is_none());
    assert!(aes_key_unwrap(&kek, &wrapped[..16]).is_none());
    assert!(aes_key_unwrap(&kek, &wrapped[..23]).is_none());
}

#[test]
fn opens_an_envelope_with_its_password_and_tells_a_wrong_one_from_tampering() {
    // 'decrypts a note locked with the same password', 'reports a wrong password without
    // returning data', 'reports tampered ciphertext as unreadable, not as a wrong password'
    let sealed = lock_note_envelope("hunter2", b"gzipped body", false);
    let mut right = NoteDecryptor::new("hunter2");
    assert_eq!(right.decrypt(&sealed, None).unwrap(), b"gzipped body");
    assert!(right.can_unlock(&sealed, None));

    let mut wrong = NoteDecryptor::new("letmein");
    assert_eq!(wrong.decrypt(&sealed, None), Err(Locked::WrongPassword));
    assert!(!wrong.can_unlock(&sealed, None));

    let tampered = lock_note_envelope("hunter2", b"gzipped body", true);
    assert_eq!(right.decrypt(&tampered, None), Err(Locked::Unreadable));
}

#[test]
fn opens_the_legacy_layout_per_note() {
    // 'unlocks per note, so a mixed-password library is partly readable'
    let (mine, data) = lock_note("hunter2", b"legacy body");
    let (theirs, other) = lock_note("other", b"legacy body");
    let mut decryptor = NoteDecryptor::new("hunter2");
    assert_eq!(
        decryptor.decrypt(&data, Some(&mine)).unwrap(),
        b"legacy body"
    );
    assert_eq!(
        decryptor.decrypt(&other, Some(&theirs)),
        Err(Locked::WrongPassword)
    );
    assert_eq!(decryptor.decrypt(&data, None), Err(Locked::Unreadable));
}

#[test]
fn treats_bad_iteration_counts_and_non_envelopes_as_unreadable() {
    // 'treats a non-positive legacy iteration count as unreadable material, not a crash',
    // 'treats a bplist that is not a cipher-version-2 envelope as unreadable'
    let (legacy, data) = lock_note("hunter2", b"x");
    let mut decryptor = NoteDecryptor::new("hunter2");
    for iterations in [0.0, -1.0, 1.5, f64::NAN, 1e12] {
        let bad = LegacyCrypto {
            iterations,
            ..legacy.clone()
        };
        assert_eq!(
            decryptor.decrypt(&data, Some(&bad)),
            Err(Locked::Unreadable)
        );
    }
    let plain = build(&P::Dict(vec![("cipherVersion", P::Int(1))]));
    assert_eq!(decryptor.decrypt(&plain, None), Err(Locked::Unreadable));
}

#[test]
fn reads_the_plist_types_an_envelope_uses() {
    // 'round-trips the types a crypto envelope uses', 'rejects non-plist and truncated input'
    let written = build(&P::Dict(vec![
        ("n", P::Int(70_000)),
        ("s", P::Str("ascii")),
        ("d", P::Data(vec![0, 1, 2])),
        ("l", P::Array(vec![P::Str("a"), P::Str("b")])),
        ("nested", P::Dict(vec![("k", P::Str("v"))])),
    ]));
    let value = parse_binary_plist(&written).unwrap();
    assert_eq!(value.get("n"), Some(&Plist::Number(70_000.0)));
    assert_eq!(value.get("s"), Some(&Plist::Str("ascii".to_owned())));
    assert_eq!(value.get("d"), Some(&Plist::Data(vec![0, 1, 2])));
    assert_eq!(
        value.get("l"),
        Some(&Plist::Array(vec![
            Plist::Str("a".to_owned()),
            Plist::Str("b".to_owned())
        ]))
    );
    assert_eq!(
        value.get("nested").and_then(|nested| nested.get("k")),
        Some(&Plist::Str("v".to_owned()))
    );
    assert_eq!(
        parse_binary_plist(&written[..20]),
        Err(PlistError::NotPlist)
    );
    assert_eq!(
        parse_binary_plist(b"not a plist at all, but long enough to have a trailer"),
        Err(PlistError::NotPlist)
    );
}

#[test]
fn reads_what_plistlib_wrote() {
    // 'reads what plistlib wrote: unicode, wide ints, bools, data', 'reads a plistlib keyed
    // archive and its UID references'
    let decode = |text: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(text)
            .unwrap()
    };
    let plain = decode(
        "YnBsaXN0MDDVAQIDBAUGBwgMDVNiaWdRZFFsUW5RcxMAAAABKgXyAEIAAaMJCgsQAQlReBIAARFwZQBoAOkAbABsAG8IExcZGx0fKCsvMTI0OQAAAAAAAAEBAAAAAAAAAA4AAAAAAAAAAAAAAAAAAABE",
    );
    let value = parse_binary_plist(&plain).unwrap();
    assert_eq!(value.get("s"), Some(&Plist::Str("h\u{e9}llo".to_owned())));
    assert_eq!(value.get("n"), Some(&Plist::Number(70_000.0)));
    assert_eq!(
        value.get("l"),
        Some(&Plist::Array(vec![
            Plist::Number(1.0),
            Plist::Bool(true),
            Plist::Str("x".to_owned())
        ]))
    );
    assert_eq!(value.get("d"), Some(&Plist::Data(vec![0, 1])));
    assert_eq!(value.get("big"), Some(&Plist::Number(5_000_000_000.0)));

    let archive = decode(
        "YnBsaXN0MDDTAQIDBAUQWSRhcmNoaXZlclgkb2JqZWN0c1QkdG9wXxAPTlNLZXllZEFyY2hpdmVypAYHDA1VJG51bGzSCAkKC1YkY2xhc3NYbWV0YWRhdGGAA4ACQgEC0Q4PWiRjbGFzc25hbWVRWNERElRyb290gAEIDxkiJzk+RElQWVtdYGNucHN4AAAAAAAAAQEAAAAAAAAAEwAAAAAAAAAAAAAAAAAAAHo=",
    );
    assert_eq!(
        parse_keyed_archive_root(&archive),
        Some(vec![("metadata".to_owned(), Plist::Data(vec![1, 2]))])
    );
    assert_eq!(
        parse_keyed_archive_root(&build(&P::Dict(vec![("a", P::Str("b"))]))),
        None
    );
}

#[test]
fn key_derivations_stop_at_the_libraries_round_budget() {
    // Two notes with their own salts, each asking for just over half the budget: the first key
    // is derived (and does not open the note), the second is not.
    let (legacy, data) = lock_note("hunter2", b"x");
    let rounds = (MAX_TOTAL_ROUNDS / 2 + 1) as f64;
    let mut decryptor = NoteDecryptor::new("hunter2");
    let salted = |salt: u8| LegacyCrypto {
        salt: vec![salt; 16],
        iterations: rounds,
        ..legacy.clone()
    };
    assert_eq!(
        decryptor.decrypt(&data, Some(&salted(8))),
        Err(Locked::WrongPassword)
    );
    assert_eq!(
        decryptor.decrypt(&data, Some(&salted(9))),
        Err(Locked::Unreadable)
    );
    // A derived key is reused without spending the budget again.
    assert_eq!(
        decryptor.decrypt(&data, Some(&salted(8))),
        Err(Locked::WrongPassword)
    );
}
