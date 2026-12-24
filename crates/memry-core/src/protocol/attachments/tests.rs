use super::*;
use crate::protocol::attachment_manifest::AttachmentChunkRef;

const FILE_KEY: [u8; 32] = [7u8; 32];

/// Frames a chunk the way a writer does: `nonce ‖ ciphertext`.
fn framed(plaintext: &[u8], nonce: [u8; 24]) -> Vec<u8> {
    let ciphertext = sodium::aead_encrypt(plaintext, None, &nonce, &FILE_KEY).expect("encrypt");
    let mut out = nonce.to_vec();
    out.extend_from_slice(&ciphertext);
    out
}

fn manifest_of(parts: &[&[u8]]) -> AttachmentManifest {
    let whole: Vec<u8> = parts.concat();
    AttachmentManifest {
        id: "att-1".to_owned(),
        filename: "f.bin".to_owned(),
        mime_type: "application/octet-stream".to_owned(),
        size: whole.len() as u64,
        checksum: hex_sha256(&whole),
        chunks: parts
            .iter()
            .enumerate()
            .map(|(index, part)| AttachmentChunkRef {
                index: index as u32,
                hash: hex_sha256(part),
                encrypted_hash: format!("{index:064}"),
                size: part.len() as u64,
            })
            .collect(),
        chunk_size: 8 * 1024 * 1024,
        created_at: 0,
    }
}

#[test]
fn a_chunk_round_trips_through_the_frame() {
    let plaintext = b"the quick brown fox";
    let bytes = framed(plaintext, [1u8; 24]);
    let decoded = decode_chunk(&bytes, &FILE_KEY, 0, &hex_sha256(plaintext), 19).expect("decode");
    assert_eq!(decoded, plaintext);
}

/// §14.3: the ciphertext hash proves the server returned what it was
/// asked for; only the plaintext hash proves it decrypts to the right
/// content. A reader that skipped this accepts a chunk from another file
/// that happens to decrypt under the same key.
#[test]
fn a_chunk_whose_plaintext_hash_disagrees_is_refused() {
    let bytes = framed(b"actually other bytes", [1u8; 24]);
    let error =
        decode_chunk(&bytes, &FILE_KEY, 3, &hex_sha256(b"expected"), 20).expect_err("must refuse");
    assert!(matches!(
        error,
        AttachmentError::ChunkHashMismatch { index: 3 }
    ));
}

#[test]
fn a_chunk_shorter_than_its_nonce_is_refused() {
    let error = decode_chunk(&[0u8; 12], &FILE_KEY, 0, "whatever", 0).expect_err("must refuse");
    assert!(matches!(
        error,
        AttachmentError::ChunkTooShort { len: 12, .. }
    ));
}

#[test]
fn a_file_assembles_in_index_order_and_checks_out() {
    let parts: [&[u8]; 3] = [b"alpha", b"beta", b"gamma"];
    let manifest = manifest_of(&parts);
    // Deliberately out of order, as concurrent fetches land.
    let decoded = vec![
        (2u32, parts[2].to_vec()),
        (0u32, parts[0].to_vec()),
        (1u32, parts[1].to_vec()),
    ];
    assert_eq!(
        assemble(&manifest, decoded).expect("assemble"),
        b"alphabetagamma"
    );
}

/// The failure this catches is a reader that concatenated in arrival
/// order: the bytes are all present and the file is wrong.
#[test]
fn a_file_assembled_from_the_wrong_bytes_fails_its_checksum() {
    let parts: [&[u8]; 2] = [b"alpha", b"beta"];
    let manifest = manifest_of(&parts);
    let decoded = vec![(0u32, b"alpha".to_vec()), (1u32, b"BETA".to_vec())];
    assert!(matches!(
        assemble(&manifest, decoded),
        Err(AttachmentError::ChecksumMismatch)
    ));
}

#[test]
fn a_missing_chunk_names_itself() {
    let parts: [&[u8]; 2] = [b"alpha", b"beta"];
    let manifest = manifest_of(&parts);
    let decoded = vec![(0u32, b"alpha".to_vec())];
    assert!(matches!(
        assemble(&manifest, decoded),
        Err(AttachmentError::MissingChunk { .. })
    ));
}

/// §14.9 again, at the decode boundary: a writer that chose a 2-byte chunk
/// size produces chunks a reader assuming 8 MiB would mis-size.
#[test]
fn a_reader_sizes_a_chunk_from_the_manifest_and_not_from_a_constant() {
    let plaintext = b"ab";
    let bytes = framed(plaintext, [1u8; 24]);
    // The right size, from the manifest.
    assert!(decode_chunk(&bytes, &FILE_KEY, 0, &hex_sha256(plaintext), 2).is_ok());
    // A reader that believed the desktop constant.
    assert!(matches!(
        decode_chunk(
            &bytes,
            &FILE_KEY,
            0,
            &hex_sha256(plaintext),
            8 * 1024 * 1024
        ),
        Err(AttachmentError::ChunkSizeMismatch { .. })
    ));
}

#[test]
fn the_presign_cap_is_the_contract_cap() {
    // §14.6. Stated here so a change to the constant is a failing test
    // rather than a silently over-long request the server rejects.
    assert_eq!(PRESIGN_BATCH_CAP, 1024);
}
